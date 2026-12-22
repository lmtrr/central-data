import { openUrl } from "@tauri-apps/plugin-opener";
import { reportError } from "./status";

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

/** Opens a link in the browser. A service such as YARN can give an address without a scheme. */
export async function openLink(url: string): Promise<void> {
  try {
    await openUrl(HAS_SCHEME.test(url) ? url : `http://${url}`);
  } catch (e) {
    reportError(`Could not open ${url}: ${String(e)}`);
  }
}

export function hdfsBrowserUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/explorer.html#${path.split("/").map(encodeURIComponent).join("/")}`;
}
