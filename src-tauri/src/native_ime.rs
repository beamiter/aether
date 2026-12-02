//! Refresh WebKit's native IM area after composing terminal geometry moves.
use crate::local_sessions::LocalSessions;
use std::sync::{Arc, Mutex};
use tauri_terminal_frame_bridge::semantic::Attachment;

#[derive(Default)]
pub(crate) struct Requests {
    serial: u64,
    high_water: u32,
    latest: Option<(Attachment, u32)>,
    applied: Option<(Attachment, u64, [i32; 4])>,
}
impl Requests {
    pub(crate) fn clear(&mut self) {
        self.serial = self.serial.saturating_add(1);
        self.latest = None;
        self.applied = None;
    }
    pub(crate) fn renderer_retired(&mut self) {
        self.clear();
        self.high_water = 0;
    }
    fn begin(&mut self, owner: &Attachment, request: u32) -> Option<u64> {
        // A document numbers every refresh and retirement in one sequence,
        // including across pane changes and ordinary composition resets.
        if request <= self.high_water {
            return None;
        }
        self.serial = self.serial.checked_add(1)?;
        self.high_water = request;
        self.latest = Some((owner.clone(), request));
        Some(self.serial)
    }
    fn apply_if_current(
        &mut self,
        serial: u64,
        owner: &Attachment,
        request: u32,
        layout: u64,
        rect: [i32; 4],
    ) -> bool {
        if !self.current(serial, owner, request)
            || self
                .applied
                .as_ref()
                .is_some_and(|(old, l, r)| old == owner && *l == layout && *r == rect)
        {
            return false;
        }
        self.applied = Some((owner.clone(), layout, rect));
        true
    }
    fn current(&self, serial: u64, owner: &Attachment, request: u32) -> bool {
        self.serial == serial && self.latest.as_ref() == Some(&(owner.clone(), request))
    }
}

#[derive(serde::Deserialize)]
struct Snapshot {
    owner: Attachment,
    request: u32,
    layout: String,
    rect: Rect,
    viewport: Size,
}
#[derive(serde::Deserialize)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
#[derive(serde::Deserialize)]
struct Size {
    width: f64,
    height: f64,
}
impl Snapshot {
    fn native_rect(&self, width: i32, height: i32) -> Option<[i32; 4]> {
        let r = &self.rect;
        let v = &self.viewport;
        if ![r.x, r.y, r.width, r.height, v.width, v.height]
            .into_iter()
            .all(f64::is_finite)
            || width <= 0
            || height <= 0
            || v.width <= 0.0
            || v.height <= 0.0
            || v.width > 32768.0
            || v.height > 32768.0
            || r.x < 0.0
            || r.y < 0.0
            || r.width <= 0.0
            || r.height <= 0.0
            || r.x + r.width > v.width
            || r.y + r.height > v.height
        {
            return None;
        }
        // DOM viewport pixels -> WebView widget logical coordinates. Allocation
        // already incorporates the native GTK scale; never multiply by DPR.
        // Ratios also account for WebKit page zoom rather than assuming 1:1.
        let sx = f64::from(width) / v.width;
        let sy = f64::from(height) / v.height;
        Some([
            (r.x * sx).round() as i32,
            (r.y * sy).round() as i32,
            (r.width * sx).round().max(1.0) as i32,
            (r.height * sy).round().max(1.0) as i32,
        ])
    }
}

// A dropped/failed asynchronous WebKit read also completes its IPC, so the
// frontend can keep exactly one read in flight and one latest refresh intent.
struct Completion<F: FnOnce()>(Option<F>);
impl<F: FnOnce()> Drop for Completion<F> {
    fn drop(&mut self) {
        if let Some(finish) = self.0.take() {
            finish();
        }
    }
}

#[tauri::command]
pub(crate) async fn refresh_terminal_ime_geometry<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    request: u32,
    retire: bool,
    requests: tauri::State<'_, Arc<Mutex<Requests>>>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    #[cfg(target_os = "linux")]
    {
        use gtk::glib::ObjectExt;
        use gtk::prelude::WidgetExt;
        use javascriptcore::ValueExt;
        use webkit2gtk::{InputMethodContextExt, WebViewExt};
        let requests = requests.inner().clone();
        let bridge = bridge.inner().clone();
        // Page navigation retires the attachment before resetting the request
        // counter. Admission holds the same session lock across both checks.
        let serial = bridge
            .lock()
            .map_err(|_| "terminal state unavailable")?
            .input(&owner, |_, _| {
                Ok(requests
                    .lock()
                    .ok()
                    .and_then(|mut gate| gate.begin(&owner, request)))
            })?;
        let Some(serial) = serial else {
            return Ok(());
        };
        if retire {
            if let Ok(mut requests) = requests.lock() {
                if requests.current(serial, &owner, request) {
                    requests.clear();
                }
            }
            return Ok(());
        }
        let (completed, mut completion) = tauri::async_runtime::channel(1);
        let finish = Completion(Some(move || {
            let _ = completed.try_send(());
        }));
        window
            .with_webview(move |platform| {
                let view = platform.inner();
                if !view.is_mapped() || !view.has_focus() {
                    return;
                }
                let geometry = (
                    view.allocated_width(),
                    view.allocated_height(),
                    view.scale_factor(),
                    view.zoom_level(),
                );
                let weak = view.downgrade();
                let Some(expected_context) = view.input_method_context() else {
                    return;
                };
                // This only reads a focused composing input. No request accepts
                // arbitrary frontend-provided native coordinates or text.
                view.evaluate_javascript(
                    "JSON.stringify(globalThis.__aetherTerminalImeGeometry?.() ?? null)",
                    None,
                    None,
                    None::<&webkit2gtk::gio::Cancellable>,
                    move |result| {
                        let _finish = finish;
                        let Some(view) = weak.upgrade() else {
                            return;
                        };
                        if !view.is_mapped()
                            || !view.has_focus()
                            || geometry
                                != (
                                    view.allocated_width(),
                                    view.allocated_height(),
                                    view.scale_factor(),
                                    view.zoom_level(),
                                )
                        {
                            return;
                        }
                        if !requests
                            .lock()
                            .ok()
                            .is_some_and(|gate| gate.current(serial, &owner, request))
                        {
                            return;
                        }
                        let Ok(value) = result else {
                            return;
                        };
                        let text = value.to_str();
                        if text.len() > 2048 {
                            return;
                        }
                        let Ok(snapshot) = serde_json::from_str::<Snapshot>(&text) else {
                            return;
                        };
                        if snapshot.owner != owner || snapshot.request != request {
                            return;
                        }
                        let Ok(layout) = snapshot.layout.parse::<u64>() else {
                            return;
                        };
                        let Some([x, y, width, height]) =
                            snapshot.native_rect(geometry.0, geometry.1)
                        else {
                            return;
                        };
                        let valid = bridge.lock().ok().is_some_and(|mut bridge| {
                            bridge
                                .input(&owner, |live, epoch| {
                                    live.validate_input_layout(epoch, layout)
                                })
                                .is_ok()
                        });
                        if !valid
                            || !requests
                                .lock()
                                .ok()
                                .is_some_and(|gate| gate.current(serial, &owner, request))
                        {
                            return;
                        }
                        // GTK/WebKit callbacks may re-enter application code. Release
                        // both state locks before calling the toolkit on its UI loop.
                        if view.input_method_context().as_ref() == Some(&expected_context)
                            && requests.lock().ok().is_some_and(|mut gate| {
                                gate.apply_if_current(
                                    serial,
                                    &owner,
                                    request,
                                    layout,
                                    [x, y, width, height],
                                )
                            })
                        {
                            expected_context.notify_cursor_area(x, y, width, height);
                        }
                    },
                );
            })
            .map_err(|e| e.to_string())?;
        let _ = completion.recv().await;
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (owner, request, retire, requests, bridge);
    Ok(())
}

#[cfg(target_os = "linux")]
pub(crate) fn install(view: &webkit2gtk::WebView, requests: Arc<Mutex<Requests>>) {
    use gtk::prelude::WidgetExt;
    use webkit2gtk::{InputMethodContextExt, WebViewExt};
    if let Some(context) = view.input_method_context() {
        let finished = requests.clone();
        context.connect_preedit_finished(move |_| {
            if let Ok(mut requests) = finished.lock() {
                requests.clear();
            }
        });
        let committed = requests.clone();
        context.connect_committed(move |_, _| {
            if let Ok(mut requests) = committed.lock() {
                requests.clear();
            }
        });
    }
    let unmap = requests.clone();
    view.connect_unmap(move |_| {
        if let Ok(mut requests) = unmap.lock() {
            requests.clear();
        }
    });
    view.connect_focus_out_event(move |_, _| {
        if let Ok(mut requests) = requests.lock() {
            requests.clear();
        }
        gtk::glib::Propagation::Proceed
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn owner(generation: u32) -> Attachment {
        Attachment {
            session: "owned".into(),
            epoch: 1,
            generation,
        }
    }
    #[test]
    fn superseded_owner_request_and_unmap_retire_deferred_work() {
        let mut requests = Requests::default();
        let a = owner(1);
        let b = owner(2);
        let first = requests.begin(&a, 1).unwrap();
        assert!(requests.current(first, &a, 1));
        assert_eq!(requests.begin(&a, 1), None);
        let next = requests.begin(&a, 2).unwrap();
        assert!(!requests.current(first, &a, 1));
        let switched = requests.begin(&b, 3).unwrap();
        assert!(!requests.current(next, &a, 2));
        assert!(requests.current(switched, &b, 3));
        assert_eq!(requests.begin(&a, 2), None);
        assert!(requests.current(switched, &b, 3));
        requests.clear();
        assert!(!requests.current(switched, &b, 3));
        assert_eq!(requests.begin(&a, 2), None);
        assert_eq!(requests.begin(&b, 3), None);
        requests.serial = u64::MAX;
        assert_eq!(requests.begin(&a, 4), None);
    }
    #[test]
    fn retiring_a_renderer_starts_a_new_request_sequence() {
        let mut requests = Requests::default();
        let old = owner(1);
        let current = owner(2);
        let old_serial = requests.begin(&old, 10).unwrap();
        requests.renderer_retired();
        let new_serial = requests.begin(&current, 1).unwrap();
        assert!(!requests.current(old_serial, &old, 10));
        assert!(requests.current(new_serial, &current, 1));
    }
    #[test]
    fn same_geometry_does_not_repeat_native_writes_and_failed_old_work_cannot_cache() {
        let mut requests = Requests::default();
        let a = owner(1);
        let rect = [69, 324, 1, 21];
        let first = requests.begin(&a, 1).unwrap();
        assert!(requests.apply_if_current(first, &a, 1, 42, rect));
        let next = requests.begin(&a, 2).unwrap();
        assert!(!requests.apply_if_current(next, &a, 2, 42, rect));
        assert!(!requests.apply_if_current(first, &a, 1, 43, [1, 2, 3, 4]));
        assert!(requests.apply_if_current(next, &a, 2, 43, rect));
        requests.clear();
        let fresh = requests.begin(&a, 3).unwrap();
        assert!(requests.apply_if_current(fresh, &a, 3, 43, rect));
    }
    fn snapshot() -> Snapshot {
        Snapshot {
            owner: owner(1),
            request: 1,
            layout: "42".into(),
            rect: Rect {
                x: 69.0,
                y: 323.5,
                width: 1.0,
                height: 21.0,
            },
            viewport: Size {
                width: 1100.0,
                height: 760.0,
            },
        }
    }
    #[test]
    fn css_to_widget_logical_coordinates_do_not_double_apply_native_scale() {
        let s = snapshot();
        assert_eq!(s.native_rect(1100, 760), Some([69, 324, 1, 21]));
        // CSS viewport halves under a 2x page zoom; GTK device scale is not
        // another multiplier: the allocation remains widget logical pixels.
        assert_eq!(s.native_rect(2200, 1520), Some([138, 647, 2, 42]));
        let mut bad = snapshot();
        bad.rect.x = f64::NAN;
        assert_eq!(bad.native_rect(1100, 760), None);
        let mut bad = snapshot();
        bad.rect.y = 800.0;
        assert_eq!(bad.native_rect(1100, 760), None);
        assert_eq!(s.native_rect(0, 760), None);
    }
}
