import { counted } from "../format";
import { reportError, reportInfo, reportSuccess } from "../status";
import { state } from "../store";
import { exportConnections, importConnections } from "./transfer";

export async function runExport() {
  try {
    if (await exportConnections()) reportSuccess(`Exported ${counted(state.connections.length, "connection")}`);
  } catch (e) {
    reportError(e);
  }
}

export async function runImport() {
  try {
    const added = await importConnections();
    if (added === null) return;
    if (added === 0) reportInfo("The file has no new connections.");
    else reportSuccess(`Imported ${counted(added, "connection")}. Enter the passwords in the connection settings.`);
  } catch (e) {
    reportError(e);
  }
}
