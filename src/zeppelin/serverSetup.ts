import { createSignal } from "solid-js";
import { promptDialog } from "../dialogs";
import { SERVER_KINDS, type ServerKind } from "../lsp/languages";
import { installServer, lspStatus, notebookServer, serverState, sparkVersion, SPARK_VERSION_SETTING, stopServer } from "../lsp/service";
import { endTask, reportError, reportSuccess, startTask, updateTask } from "../status";
import { setSetting } from "../store";

const SPARK_RELEASE = /^[34]\.\d+\.\d+$/;
const LABELS = { python: "Python / PySpark", scala: "Scala / Spark" };

const [installing, setInstalling] = createSignal<ServerKind | null>(null);
const [switching, setSwitching] = createSignal(false);
const busy = () => switching() || !!installing() || SERVER_KINDS.some(kind =>
  ["Starting", "Stopping"].includes(serverState(kind)?.phase ?? ""));

/** A server must not start by itself during this time. */
export const isSettingUp = (kind: ServerKind) => switching() || installing() === kind;

async function chooseVersion() {
  const value = (await promptDialog({
    title: "Spark version for all notebooks", initialValue: sparkVersion(),
    message: "Use a Spark 3 or 4 release, such as 3.5.5. Local servers restart. Set up Python once per release.",
    confirmLabel: "Apply",
    problem: version => version === sparkVersion() || SPARK_RELEASE.test(version) ? null : "Enter a Spark release such as 3.5.5.",
  }))?.trim();
  if (!value || value === sparkVersion() || busy()) return;
  const active = SERVER_KINDS.filter(kind => serverState(kind)?.server);
  setSwitching(true);
  try {
    await Promise.all(SERVER_KINDS.map(stopServer));
    setSetting(SPARK_VERSION_SETTING, value);
    await Promise.all(active.map(notebookServer));
  } catch (error) {
    reportError(error);
  } finally {
    setSwitching(false);
  }
}

async function install(kind: ServerKind) {
  if (busy()) return;
  const label = `Starting ${LABELS[kind]}`;
  const task = startTask(label);
  setInstalling(kind);
  try {
    await stopServer(kind);
    if (!(await lspStatus(kind)).installed) {
      await installServer(kind, line => updateTask(task, { label: `${label}: ${line}` }));
    }
    if (await notebookServer(kind)) reportSuccess(`${LABELS[kind]} language server active`);
  } catch (error) {
    reportError(error);
  } finally {
    endTask(task);
    setInstalling(null);
  }
}

function serverItem(kind: ServerKind) {
  const phase = installing() === kind ? "Setting Up" : serverState(kind)?.phase;
  const action = phase === "Active" || phase === "Failed" ? "Restart" : "Set Up";
  return {
    label: `${action} ${LABELS[kind]}${phase ? ` (${phase})` : ""}`,
    disabled: busy(),
    onClick: () => void install(kind),
  };
}

export const serverMenu = () => [
  ...SERVER_KINDS.map(serverItem),
  { label: `Spark Version: ${sparkVersion()}`, disabled: busy(), onClick: () => void chooseVersion() },
];
