//! Return an explicitly selected native directory to WebKit's own FileList.
use gtk::prelude::*;
use std::{cell::RefCell, rc::Rc};
use webkit2gtk::{FileChooserRequest, FileChooserRequestExt, WebView, WebViewExt};

const FOLDER_MIME: &str = "application/x-aether-folder-snapshot";
type Request = Rc<RefCell<Option<FileChooserRequest>>>;
type Pending = Rc<RefCell<Option<(gtk::FileChooserNative, Request)>>>;

fn cancel(pending: &Pending) {
    let active = pending.borrow_mut().take();
    if let Some((dialog, request)) = active {
        if let Some(request) = request.borrow_mut().take() {
            request.cancel();
        }
        dialog.destroy();
    }
}

pub(crate) fn install(view: &WebView) {
    let pending: Pending = Rc::default();
    let on_destroy = pending.clone();
    view.connect_destroy(move |_| cancel(&on_destroy));
    let on_load = pending.clone();
    view.connect_load_changed(move |_, event| {
        if event == webkit2gtk::LoadEvent::Started {
            cancel(&on_load);
        }
    });
    view.connect_run_file_chooser(move |view, request| {
        let types = request.mime_types();
        if types.len() != 1 || types[0].as_str() != FOLDER_MIME {
            return false;
        }
        let trusted = view
            .uri()
            .and_then(|uri| tauri::Url::parse(&uri).ok())
            .is_some_and(|uri| uri.scheme() == "tauri" && uri.host_str() == Some("localhost"));
        if !trusted || !request.selects_multiple() || pending.borrow().is_some() {
            request.cancel();
            return true;
        }
        let Some(parent) = view
            .toplevel()
            .and_then(|widget| widget.downcast::<gtk::Window>().ok())
        else {
            request.cancel();
            return true;
        };
        let dialog = gtk::FileChooserNative::new(
            Some("Select Folder"),
            Some(&parent),
            gtk::FileChooserAction::SelectFolder,
            Some("Select"),
            Some("Cancel"),
        );
        dialog.set_local_only(true);
        dialog.set_modal(true);
        let request = Rc::new(RefCell::new(Some(request.clone())));
        *pending.borrow_mut() = Some((dialog.clone(), request.clone()));
        let on_response = pending.clone();
        let original_uri = view.uri();
        let weak_view = view.downgrade();
        dialog.connect_response(move |dialog, response| {
            on_response.borrow_mut().take();
            if let Some(request) = request.borrow_mut().take() {
                let still_trusted = weak_view
                    .upgrade()
                    .is_some_and(|view| view.uri() == original_uri);
                let selected = if still_trusted && response == gtk::ResponseType::Accept {
                    dialog.filename().filter(|path| {
                        path.is_absolute() && path.is_dir() && path.to_str().is_some()
                    })
                } else {
                    None
                };
                if let Some(path) = selected {
                    if let Ok(url) = tauri::Url::from_file_path(path) {
                        // WebKit unescapes the argument once, including literal '%' and UTF-8.
                        request.select_files(&[url.path()]);
                    } else {
                        request.cancel();
                    }
                } else {
                    request.cancel();
                }
            }
            dialog.destroy();
        });
        dialog.show();
        true
    });
}
