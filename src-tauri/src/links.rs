use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Runtime, Url};

const DEV_HOST: &str = "localhost";

#[derive(Debug, PartialEq)]
enum Navigation {
    Allow,
    OpenInBrowser,
    Refuse,
}

/// The notebook output of a server can have links. Such a link must not replace the app in its window.
fn navigation(url: &Url, is_dev: bool) -> Navigation {
    let is_app = url.scheme() == "tauri" || (is_dev && url.host_str() == Some(DEV_HOST));
    if is_app {
        // A link to a place in an HTML output has the address of the app, and it would show the app in the output.
        let is_start_page = matches!(url.path(), "" | "/") && url.fragment().is_none();
        return if is_start_page { Navigation::Allow } else { Navigation::Refuse };
    }
    match url.scheme() {
        "about" => Navigation::Allow,
        "http" | "https" => Navigation::OpenInBrowser,
        _ => Navigation::Refuse,
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("links")
        .on_navigation(|_, url| {
            let action = navigation(url, tauri::is_dev());
            if action == Navigation::OpenInBrowser {
                if let Err(e) = tauri_plugin_opener::open_url(url, None::<&str>) {
                    log::warn!("cannot open a link in the browser: {e}");
                }
            }
            action == Navigation::Allow
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn in_release(url: &str) -> Navigation {
        navigation(&Url::parse(url).unwrap(), false)
    }

    #[test]
    fn a_link_opens_in_the_browser_and_not_in_the_app() {
        for url in ["https://example.com/", "http://spark:4040/jobs", "http://localhost:1420/"] {
            assert_eq!(in_release(url), Navigation::OpenInBrowser, "{url}");
        }
        for url in ["tauri://localhost/#part", "tauri://localhost/jobs", "file:///etc/hosts", "javascript:alert(1)"] {
            assert_eq!(in_release(url), Navigation::Refuse, "{url}");
        }
    }

    #[test]
    fn the_page_of_the_app_and_an_html_output_can_load() {
        for url in ["tauri://localhost", "tauri://localhost/", "about:srcdoc", "about:blank"] {
            assert_eq!(in_release(url), Navigation::Allow, "{url}");
        }
        assert_eq!(navigation(&Url::parse("http://localhost:1420/").unwrap(), true), Navigation::Allow);
    }
}
