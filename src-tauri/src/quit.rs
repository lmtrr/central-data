use std::sync::atomic::{AtomicBool, Ordering};

static TRANSFERS_RUNNING: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn set_transfers_running(running: bool) {
    TRANSFERS_RUNNING.store(running, Ordering::Relaxed);
}

#[cfg(target_os = "macos")]
pub use macos::ask_during_transfers;

#[cfg(target_os = "macos")]
mod macos {
    use super::TRANSFERS_RUNNING;
    use crate::MAIN_WINDOW;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{ffi, sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};
    use std::sync::atomic::Ordering;
    use std::sync::OnceLock;
    use tauri::{AppHandle, Manager};

    type ShouldTerminate = extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> NSApplicationTerminateReply;
    // The Objective-C types of the method: it gives an unsigned integer, and it gets the application.
    const SHOULD_TERMINATE_TYPES: &std::ffi::CStr = c"Q@:@";

    static APP: OnceLock<AppHandle> = OnceLock::new();

    /// A quit from the Dock, a logout and a shutdown do not close the window, so the page cannot ask its question.
    /// macOS asks the application delegate first, but the delegate of tao does not have this method.
    pub fn ask_during_transfers(app: &AppHandle) {
        let Some(main_thread) = MainThreadMarker::new() else {
            return;
        };
        let Some(delegate) = NSApplication::sharedApplication(main_thread).delegate() else {
            return;
        };
        if APP.set(app.clone()).is_err() {
            return;
        }
        let delegate: &AnyObject = (*delegate).as_ref();
        let class: *const AnyClass = delegate.class();
        // SAFETY: the function has the signature of the types. class_addMethod does not replace a method of this class.
        let added = unsafe {
            let implementation = std::mem::transmute::<ShouldTerminate, Imp>(should_terminate);
            ffi::class_addMethod(class.cast_mut(), sel!(applicationShouldTerminate:), implementation, SHOULD_TERMINATE_TYPES.as_ptr())
        };
        if !added.as_bool() {
            log::warn!("the app cannot ask before a quit from the Dock");
        }
    }

    extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> NSApplicationTerminateReply {
        if !TRANSFERS_RUNNING.load(Ordering::Relaxed) {
            return NSApplicationTerminateReply::TerminateNow;
        }
        let Some(window) = APP.get().and_then(|app| app.get_webview_window(MAIN_WINDOW)) else {
            return NSApplicationTerminateReply::TerminateNow;
        };
        // The close request must not run inside this call of macOS.
        tauri::async_runtime::spawn(async move {
            let _ = window.unminimize();
            let _ = window.set_focus();
            if let Err(e) = window.close() {
                log::warn!("cannot ask about the transfers: {e}");
            }
        });
        NSApplicationTerminateReply::TerminateCancel
    }
}
