//! Native window alpha. The page remains opaque at 100%; this never simulates
//! opacity by dimming CSS or changing terminal palette/rendered cell colors.
use serde::Serialize;
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Status {
    pub backend: String,
    pub supported: bool,
    pub applied: bool,
    pub message: String,
    pub native_opacity: f64,
}
pub(crate) const DEFAULT: f64 = 1.0;
pub(crate) fn validate(value: f64) -> Result<(), String> {
    if !value.is_finite() || !(0.05..=1.0).contains(&value) {
        return Err("Window opacity must be between 5% and 100%.".into());
    }
    Ok(())
}
fn status(backend: &str, supported: bool, requested: f64, actual: f64) -> Status {
    let applied = (requested - 1.0).abs() < f64::EPSILON
        || supported && (actual - requested).abs() <= 1.0 / 255.0 + 0.00001;
    let message = if !supported {
        match backend {"x11"=>"Native X11 transparency needs a compositing manager; this screen reports none. Fully opaque (100%) remains available.","wayland"=>"This Wayland window has no verified alpha-capable surface; opacity is unavailable. Fully opaque (100%) remains available.",_=>"Native window opacity is unavailable on this window backend. Fully opaque (100%) remains available."}.into()
    } else if requested == 1.0 {
        String::new()
    } else if !applied {
        "Saved, but GTK did not accept the requested window opacity.".into()
    } else if backend == "wayland" {
        "Native GTK opacity applied on an RGBA Wayland surface; the compositor controls the final display.".into()
    } else {
        String::new()
    };
    Status {
        backend: backend.into(),
        supported,
        applied,
        message,
        native_opacity: actual,
    }
}
#[cfg(target_os = "linux")]
pub(crate) fn apply_now<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    requested: f64,
) -> Result<Status, String> {
    use gtk::prelude::*;
    validate(requested)?;
    let native = window.gtk_window().map_err(|error| error.to_string())?;
    gtk::prelude::WidgetExt::set_opacity(&native, requested);
    if requested < 1.0 {
        if let Some(surface) = native.window() {
            surface.set_opaque_region(None);
        }
    }
    native.queue_draw();
    inspect_now(window, requested)
}
#[cfg(target_os = "linux")]
fn inspect_now<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    requested: f64,
) -> Result<Status, String> {
    use gtk::prelude::*;
    let native = window.gtk_window().map_err(|error| error.to_string())?;
    let display = gtk::prelude::WidgetExt::display(&native);
    let backend = if display.is::<gdkx11::X11Display>() {
        "x11"
    } else if display.type_().name() == "GdkWaylandDisplay" {
        "wayland"
    } else {
        "unknown"
    };
    let rgba = native.visual().is_some_and(|visual| visual.depth() == 32);
    let supported = match backend {
        "x11" => {
            gtk::prelude::WidgetExt::screen(&native).is_some_and(|screen| screen.is_composited())
        }
        "wayland" => rgba,
        _ => false,
    };
    Ok(status(
        backend,
        supported,
        requested,
        gtk::prelude::WidgetExt::opacity(&native),
    ))
}
#[cfg(not(target_os = "linux"))]
pub(crate) fn apply_now<R: tauri::Runtime>(
    _window: &tauri::WebviewWindow<R>,
    requested: f64,
) -> Result<Status, String> {
    validate(requested)?;
    Ok(status("unknown", false, requested, 1.0))
}
#[cfg(not(target_os = "linux"))]
fn inspect_now<R: tauri::Runtime>(
    _window: &tauri::WebviewWindow<R>,
    requested: f64,
) -> Result<Status, String> {
    Ok(status("unknown", false, requested, 1.0))
}
pub(crate) async fn apply<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    requested: f64,
) -> Result<Status, String> {
    on_main(window, move |window| apply_now(window, requested)).await
}
pub(crate) async fn inspect<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    requested: f64,
) -> Result<Status, String> {
    on_main(window, move |window| inspect_now(window, requested)).await
}
async fn on_main<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    operation: impl FnOnce(&tauri::WebviewWindow<R>) -> Result<Status, String> + Send + 'static,
) -> Result<Status, String> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = send.send(operation(&target));
        })
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        receive
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "Native opacity callback did not complete.".to_string())?
    })
    .await
    .map_err(|_| "Native opacity worker is unavailable.".to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opacity_bounds_and_backend_feedback_do_not_claim_unsupported_transparency() {
        for value in [0.05, 0.5, 0.975, 1.0] {
            validate(value).unwrap();
        }
        for value in [0.0, 0.049, 1.01, f64::NAN, f64::INFINITY] {
            assert!(validate(value).is_err());
        }
        let unavailable = status("x11", false, 0.5, 0.5);
        assert!(!unavailable.applied);
        assert!(unavailable.message.contains("compositing manager"));
        let opaque = status("x11", false, 1.0, 1.0);
        assert!(opaque.applied);
        assert!(!opaque.supported);
        assert!(opaque.message.contains("compositing manager"));
        assert!(opaque.message.contains("100%"));
        assert!(status("wayland", false, 0.5, 0.5)
            .message
            .contains("unavailable"));
        assert!(status("wayland", true, 0.5, 128.0 / 255.0).applied);
    }
}
