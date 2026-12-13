//! Only a one-shot GTK response constructs an approved line. The permit
//! excludes overlapping reviews across the agent, corrections and history.
use gtk::prelude::*;
use jterm_core::agent::is_dangerous;
use std::{
    cell::Cell,
    sync::atomic::{AtomicBool, Ordering},
};

static VISIBLE: AtomicBool = AtomicBool::new(false);
pub(crate) struct Guard(());

impl Guard {
    pub(crate) fn claim() -> Result<Self, String> {
        VISIBLE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self(()))
            .map_err(|_| "Finish the open command review first.".into())
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        VISIBLE.store(false, Ordering::Release);
    }
}

pub(crate) struct Approved(String);
pub(crate) enum Purpose {
    Agent,
    History(String),
    Correction(String),
}
impl Approved {
    pub(crate) fn line(&self) -> &str {
        &self.0
    }
}

pub(crate) async fn ask<R: tauri::Runtime>(
    _permit: &Guard,
    window: tauri::WebviewWindow<R>,
    epoch: u32,
    purpose: Purpose,
    draft: String,
) -> Result<Option<Approved>, String> {
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(parent) = target.gtk_window() else {
                return;
            };
            let dialog = gtk::Dialog::with_buttons(
                Some("Review one local command"),
                Some(&parent),
                gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
                &[
                    ("Cancel", gtk::ResponseType::Cancel),
                    ("Run once", gtk::ResponseType::Accept),
                ],
            );
            dialog.set_default_size(
                parent.allocated_width().saturating_sub(64).clamp(280, 620),
                -1,
            );
            dialog.set_default_response(gtk::ResponseType::Cancel);
            let content = dialog.content_area();
            content.set_border_width(14);
            content.set_spacing(12);
            let message = match purpose {
                Purpose::History(sequence) => format!("Run command #{sequence} again in local jsh #{epoch}?\nThis uses the current shell directory and environment."),
                Purpose::Correction(sequence) => format!("Run this correction for command #{sequence} once in local jsh #{epoch}?"),
                Purpose::Agent => format!("Run this command once in local jsh #{epoch}?"),
            };
            let label = gtk::Label::new(Some(&message));
            label.set_max_width_chars(55);
            label.set_line_wrap(true);
            label.set_xalign(0.0);
            content.pack_start(&label, false, false, 0);
            let scroll = gtk::ScrolledWindow::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
            scroll.set_policy(gtk::PolicyType::Never, gtk::PolicyType::Automatic);
            scroll.set_shadow_type(gtk::ShadowType::In);
            scroll
                .set_min_content_width(parent.allocated_width().saturating_sub(96).clamp(236, 580));
            scroll.set_min_content_height(
                parent.allocated_height().saturating_sub(290).clamp(64, 160),
            );
            let text = gtk::TextView::new();
            text.set_wrap_mode(gtk::WrapMode::Char);
            text.set_monospace(true);
            text.set_editable(false);
            text.set_cursor_visible(false);
            text.set_accepts_tab(false);
            text.set_left_margin(8);
            text.set_right_margin(8);
            text.set_top_margin(8);
            text.set_bottom_margin(8);
            text.set_direction(gtk::TextDirection::Ltr);
            let Some(buffer) = text.buffer() else {
                return;
            };
            buffer.set_text(&draft);
            scroll.add(&text);
            content.pack_start(&scroll, true, true, 0);
            let warning = is_dangerous(&draft).map(|reason| {
                let label = gtk::Label::new(Some(reason));
                label.set_xalign(0.0);
                label.set_line_wrap(true);
                label.set_max_width_chars(46);
                content.pack_start(&label, false, false, 0);
                let acknowledge =
                    gtk::CheckButton::with_label("I reviewed the risk and this exact line");
                content.pack_start(&acknowledge, false, false, 0);
                dialog.set_response_sensitive(gtk::ResponseType::Accept, false);
                let weak = dialog.downgrade();
                acknowledge.connect_toggled(move |button| {
                    if let Some(dialog) = weak.upgrade() {
                        dialog
                            .set_response_sensitive(gtk::ResponseType::Accept, button.is_active());
                    }
                });
                acknowledge
            });
            if let Some(action) = dialog.widget_for_response(gtk::ResponseType::Accept) {
                action.style_context().add_class(if warning.is_some() {
                    "destructive-action"
                } else {
                    "suggested-action"
                });
            }
            let line = Cell::new(Some(draft));
            dialog.connect_response(move |dialog, response| {
                let Some(draft) = line.take() else {
                    return;
                };
                let accepted = response == gtk::ResponseType::Accept
                    && warning.as_ref().is_none_or(|button| button.is_active());
                let _ = sender.try_send(accepted.then_some(Approved(draft)));
                dialog.close();
            });
            dialog.show_all();
            if let Some(cancel) = dialog.widget_for_response(gtk::ResponseType::Cancel) {
                cancel.grab_focus();
            }
            dialog.present();
        })
        .map_err(|_| "Could not open a native command review.")?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "The native command review closed.".into())
}
