import { reportError, reportSuccess } from "../status";
import type { SidecarApi } from "./live";

export async function restartInterpreter(api: SidecarApi, settingId: string, noteId: string): Promise<void> {
  try {
    await api("zeppelin.interpreter.restart", { settingId, noteId });
    reportSuccess("Interpreter restarted");
  } catch (e) {
    reportError(e);
  }
}
