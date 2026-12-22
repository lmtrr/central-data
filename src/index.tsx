/* @refresh reload */
import "./styles.css";
import { reportUnexpectedErrors, showStartFailure } from "./unexpectedErrors";

async function start() {
  if (import.meta.env.VITE_MOCK_IPC) {
    // The mock is not in the repository. A glob lets the build pass when the file is absent.
    const mocks = import.meta.glob("./mock/ipc.ts");
    await mocks["./mock/ipc.ts"]?.();
  }
  const { isTauri } = await import("@tauri-apps/api/core");
  if (isTauri()) document.documentElement.classList.add("vibrant");
  const { render } = await import("solid-js/web");
  const App = (await import("./App")).default;
  const root = document.getElementById("root");
  if (!root) throw new Error("root element not found");
  const { keepTypedText } = await import("./textinput");
  keepTypedText();
  const { installAppearance } = await import("./appearance");
  installAppearance();
  reportUnexpectedErrors();
  render(() => <App />, root);
}

start().catch(showStartFailure);
