mod backend;
#[cfg(target_os = "macos")]
mod certificates;
mod chosen_files;
#[cfg(target_os = "macos")]
mod device_auth;
#[cfg(target_os = "macos")]
mod drag;
mod drag_download;
mod links;
mod logs;
mod lsp;
mod open_files;
mod passwords;
mod quit;
mod result_files;
mod result_pages;
mod saved_state;
mod search_path;
mod secrets;
mod sidecar;
mod ssh;
mod ssh_hosts;
mod tunnel;
mod tunnel_params;
#[cfg(target_os = "macos")]
mod typed_text;

use backend::SidecarState;
use std::sync::{Arc, Mutex};
use tauri::menu::Menu;
use tauri::Manager;

const KEYCHAIN_SERVICE: &str = "dev.centraldata.desktop";
const MAIN_WINDOW: &str = "main";
const QUIT_MENU_ID: &str = "quit";

/// The default menu, but Quit closes the window. Then the page saves drafts and settings first,
/// and the app ends after its last window.
fn app_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    #[cfg(target_os = "macos")]
    if let Some(tauri::menu::MenuItemKind::Submenu(app_submenu)) = menu.items()?.first() {
        let last = app_submenu.items()?.len().saturating_sub(1);
        app_submenu.remove_at(last)?;
        let title = format!("Quit {}", app.package_info().name);
        app_submenu.append(&tauri::menu::MenuItem::with_id(
            app,
            QUIT_MENU_ID,
            title,
            true,
            Some("CmdOrCtrl+Q"),
        )?)?;
    }
    Ok(menu)
}

#[cfg(not(debug_assertions))]
fn show_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let shown = window
        .unminimize()
        .and_then(|()| window.show())
        .and_then(|()| window.set_focus());
    if let Err(e) = shown {
        log::warn!("cannot show the window for a second start: {e}");
    }
}

pub fn run() {
    search_path::add_user_folders();
    #[cfg(target_os = "macos")]
    typed_text::leave_typed_text_alone();
    let open_files = open_files::raise_limit();
    let builder = tauri::Builder::default();
    // Two copies overwrite the settings of each other. A debug build can still run next to the
    // installed app. The plugin must be the first one.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _folder| {
        show_main_window(app)
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(links::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // Keeps the size and the position of the window between starts.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .menu(app_menu)
        .on_menu_event(|app, event| {
            if event.id() != QUIT_MENU_ID {
                return;
            }
            let closed = app
                .get_webview_window(MAIN_WINDOW)
                .map(|window| window.close());
            if !matches!(closed, Some(Ok(()))) {
                app.exit(0);
            }
        })
        .setup(|app| {
            logs::start(app.handle());
            saved_state::prepare(app);
            #[cfg(target_os = "macos")]
            quit::ask_during_transfers(app.handle());
            if let Err(e) = open_files {
                log::warn!("cannot raise the limit of open files: {e}");
            }
            app.manage(lsp::LspState::default());
            app.manage(result_files::Exports::default());
            app.manage(result_pages::Pages::default());
            let keychain = secrets::Keychain { service: KEYCHAIN_SERVICE };
            let vault = Arc::new(Mutex::new(secrets::Vault::new(keychain)));
            app.manage(SidecarState::new(app.handle().clone(), vault));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            backend::sidecar_call,
            result_files::export_result_csv,
            saved_state::saved_state_problem,
            saved_state::back_up_saved_state,
            chosen_files::save_json,
            chosen_files::save_png,
            chosen_files::open_json,
            result_files::start_csv,
            result_files::start_log,
            result_files::append_export,
            result_files::finish_export,
            result_pages::snapshot_result,
            result_pages::inspect_tables,
            result_pages::notebook_sources,
            result_pages::result_page,
            result_pages::query_result,
            result_pages::export_saved_csv,
            result_pages::close_result,
            passwords::secrets_set,
            passwords::secret_delete,
            passwords::secret_copy,
            passwords::secret_exists,
            passwords::secret_reveal,
            backend::tunnel_open,
            backend::tunnel_close,
            ssh_hosts::ssh_hosts,
            drag_download::drag_file_promise,
            quit::set_transfers_running,
            logs::reveal_logs,
            lsp::lsp_status,
            lsp::lsp_install,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            lsp::lsp_write_file,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<SidecarState>().stop();
                app.state::<result_files::Exports>().discard_all();
                drag_download::remove_drag_folders();
                app.state::<lsp::LspState>().stop_all();
            }
        });
}
