//! Wake the native work card after a committed Workspace change.
use gtk::{gio, glib, prelude::*};
use std::{
    cell::Cell,
    rc::Rc,
    sync::{Arc, Mutex},
};
use tauri::ipc::Channel;

#[derive(Clone, Default)]
pub(super) struct AttentionWake(Arc<Mutex<Option<Channel<()>>>>);

impl AttentionWake {
    pub fn subscribe(&self, stream: Channel<()>) -> Result<(), String> {
        let mut sink = self
            .0
            .lock()
            .map_err(|_| "Workspace attention is unavailable")?;
        *sink = Some(stream);
        Ok(())
    }

    pub fn clear(&self) {
        if let Ok(mut sink) = self.0.lock() {
            *sink = None;
        }
    }

    pub fn install(&self, window: &gtk::ApplicationWindow) {
        let Ok(hint) = jterm_core::agent_workspace::native_catalog_hint_path() else {
            return;
        };
        let Ok(monitor) = gio::File::for_path(hint)
            .monitor_file(gio::FileMonitorFlags::WATCH_MOVES, gio::Cancellable::NONE)
        else {
            return;
        };
        monitor.set_rate_limit(0);
        let wake = self.clone();
        let scheduled = Rc::new(Cell::new(false));
        monitor.connect_changed(move |_, _, _, kind| {
            if !matches!(
                kind,
                gio::FileMonitorEvent::Changed
                    | gio::FileMonitorEvent::Created
                    | gio::FileMonitorEvent::MovedIn
            ) {
                return;
            }
            if scheduled.replace(true) {
                return;
            }
            let scheduled = scheduled.clone();
            let wake = wake.clone();
            glib::idle_add_local_once(move || {
                scheduled.set(false);
                // File notifications carry no task data or permissions. The
                // card requests its scoped projection through Workspace IPC.
                let stream = wake.0.lock().ok().and_then(|sink| sink.clone());
                if let Some(stream) = stream {
                    let _ = stream.send(());
                }
            });
        });
        let wake = self.clone();
        window.connect_destroy(move |_| {
            monitor.cancel();
            let stream = wake.0.lock().ok().and_then(|mut sink| sink.take());
            // Dropping the last frontend Channel evaluates its end callback.
            // Tauri still borrows its window store during GTK destruction.
            glib::idle_add_local_once(move || drop(stream));
        });
    }
}
