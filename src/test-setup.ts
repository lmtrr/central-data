import { configure } from "@solidjs/testing-library";
import { vi } from "vitest";

// Without the shell, each change of a setting gives an error some time later, also during the next test.
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: { load: async () => ({ get: async () => undefined, set: async () => {}, save: async () => {} }) },
}));

// jsdom has no layout. CodeMirror measures the selection with these calls.
if (typeof Range !== "undefined") {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
}

// The default is one second. On a busy computer, the import of the editor can need more time.
const WAIT_LIMIT_MS = 5000;
configure({ asyncUtilTimeout: WAIT_LIMIT_MS });
