import { reportError, reportInfo, reportSuccess } from "../status";
import { state } from "../store";
import { exportConnections, importConnections } from "./transfer";

const counted = (n: number) => `${n} connection${n === 1 ? "" : "s"}`;

export async function runExport() {
  try {
    if (await exportConnections()) reportSuccess(`Exported ${counted(state.connections.length)}`);
  } catch (e) {
    reportError(e);
  }
}

export async function runImport() {
  try {
    const added = await importConnections();
    if (added === null) return;
    if (added === 0) reportInfo("The file has no new connections.");
    else reportSuccess(`Imported ${counted(added)}. Enter the passwords in the connection settings.`);
  } catch (e) {
    reportError(e);
  }
}
