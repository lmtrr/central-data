import { EditorState, type Extension } from "@codemirror/state";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { promptDialog } from "../dialogs";
import { sqlTables } from "../editor/sqlCompletion";
import { sqlDiagnostics } from "../editor/sqlDiagnostics";
import { SERVER_KINDS, serverKindFor, type ServerKind } from "../lsp/languages";
import { installServer, lspStatus, notebookServer, registerCellRevealer, serverState, sparkVersion, SPARK_VERSION_SETTING, stopServer, watchServer } from "../lsp/service";
import { setSetting } from "../store";
import { endTask, reportError, reportSuccess, startTask, updateTask } from "../status";
import { frameColumns } from "./frameColumns";
import { interpreterCompletion } from "./interpreterCompletion";
import { sqlCatalog, tablesMadeIn } from "./sqlCatalog";
import { languageFor } from "./languages";
import { interpreterResolver, type InterpreterResolver } from "./interpreters";
import type { LiveSession } from "./live";
import type { ZeppelinNote } from "./types";
import { sparkWorkspace } from "./workspace";

const SPARK_RELEASE = /^[34]\.\d+\.\d+$/;

const labels = { python: "Python / PySpark", scala: "Scala / Spark" };
const [installing, setInstalling] = createSignal<ServerKind | null>(null);
const [switching, setSwitching] = createSignal(false);
const busy = () => switching() || !!installing() || SERVER_KINDS.some(kind =>
  ["Starting", "Stopping"].includes(serverState(kind)?.phase ?? ""));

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
  const label = `Starting ${labels[kind]}`;
  const task = startTask(label);
  setInstalling(kind);
  try {
    await stopServer(kind);
    if (!(await lspStatus(kind)).installed) {
      await installServer(kind, line => updateTask(task, { label: `${label}: ${line}` }));
    }
    if (await notebookServer(kind)) reportSuccess(`${labels[kind]} language server active`);
  } catch (error) {
    reportError(error);
  } finally {
    endTask(task);
    setInstalling(null);
  }
}

export function notebookIntelligence(
  key: string,
  note: () => ZeppelinNote | null,
  live: () => LiveSession | null,
  write: (id: string, text: string) => void,
  reveal: (id: string) => Promise<void>,
  resolver: () => InterpreterResolver = () => interpreterResolver(note()?.defaultInterpreterGroup, null),
  runGroup?: () => string | null | undefined,
) {
  const [requested, setRequested] = createSignal<Partial<Record<ServerKind, boolean>>>({});
  const attached = {
    python: createMemo(() => requested().python ? serverState("python")?.server : undefined),
    scala: createMemo(() => requested().scala ? serverState("scala")?.server : undefined),
  };
  const [focused, setFocused] = createSignal<string>();
  const cells = createMemo(() => {
    const resolve = resolver();
    return (note()?.paragraphs ?? []).map(({ id, text }) => ({ id, text: text ?? "", interpreter: resolve(text) }));
  }, [], { equals: (a, b) => a.length === b.length && a.every((c, i) =>
    c.id === b[i].id && c.text === b[i].text && c.interpreter === b[i].interpreter) });
  const byId = createMemo(() => new Map(cells().map(c => [c.id, c])));
  const names = createMemo(() => tablesMadeIn(cells().map(c => c.text)), [] as string[], {
    equals: (a, b) => a.length === b.length && a.every((name, i) => name === b[i]),
  });
  const finished = createMemo(() => note()?.paragraphs.filter(p => p.status === "FINISHED") ?? [], [], {
    equals: (a, b) => a.length === b.length && a.every((p, i) => p.id === b[i].id && p.text === b[i].text &&
      p.dateFinished === b[i].dateFinished && p.dateUpdated === b[i].dateUpdated && p.results === b[i].results),
  });
  const workspace = sparkWorkspace(key, finished, resolver, runGroup);
  const frameHints = (kind: ServerKind) => createMemo(() => {
    const autocomplete = frameColumns(workspace.verified(), kind, workspace.interpreter);
    return EditorState.languageData.of(() => [{ autocomplete }]);
  });
  const frames = { python: frameHints("python"), scala: frameHints("scala") };
  const catalog = createMemo(() => sqlCatalog(workspace.invalid() ? [] : workspace.verified(), workspace.interpreter));
  const tables = createMemo(() => sqlTables(names(), catalog().columns, catalog().functions, catalog().relations));
  const sparkTables = createMemo(() => {
    const spark = workspace.verified().filter(p => workspace.interpreter(p) === "spark.sql");
    const { columns, functions, relations } = sqlCatalog(workspace.invalid() ? [] : spark, workspace.interpreter);
    const current = new Set(workspace.tables().map(t => t.path.toLowerCase()));
    for (const name of relations) {
      const id = name.toLowerCase();
      if (id.includes(".") && workspace.listed().has(id.slice(0, id.lastIndexOf("."))) && !current.has(id)) {
        relations.delete(name);
        columns.delete(name);
      }
    }
    for (const table of workspace.tables()) {
      relations.add(table.path);
      if (table.fields.length || !columns.has(table.path)) columns.set(table.path, table.fields.map(f => f.name));
    }
    const known = new Set([...columns.keys()].map(name => name.toLowerCase()));
    for (const table of workspace.shared()) {
      const id = table.path.toLowerCase();
      if (known.has(id) || workspace.listed().has(id.slice(0, id.lastIndexOf(".")))) continue;
      relations.add(table.path);
      columns.set(table.path, table.fields.map(f => f.name));
    }
    const described = new Set([...columns.keys()].map(name => name.toLowerCase()));
    for (const name of names()) if (!described.has(name.toLowerCase())) columns.set(name, []);
    return [sqlTables(names(), columns, functions, relations), sqlDiagnostics(columns, workspace.listed())];
  });
  const active = createMemo(() => serverKindFor(byId().get(focused() ?? "")?.interpreter));

  createEffect(() => {
    const kind = active();
    if (!kind || switching() || installing() === kind) return;
    setRequested(prev => ({ ...prev, [kind]: true }));
    untrack(() => void notebookServer(kind));
  });

  for (const kind of SERVER_KINDS) {
    const server = attached[kind];
    const watching = createMemo(() => requested()[kind]);
    createEffect(() => {
      if (watching()) onCleanup(watchServer(kind));
    });
    createEffect(() => {
      const current = server();
      if (!current) return;
      onCleanup(() => current.closeNote(key));
      createEffect(() => {
        const group = cells().filter(c => serverKindFor(c.interpreter) === kind);
        current.setCells(key, group, write);
        for (const cell of group) {
          onCleanup(registerCellRevealer(current.cellUri(key, cell.id), () => reveal(cell.id)));
        }
      });
    });
  }

  function editor(id: string) {
    const interpreter = createMemo(() => byId().get(id)?.interpreter ?? null);
    const autocomplete = interpreterCompletion(async (text, pos) => live()?.complete(id, text, pos) ?? []);
    const remote = EditorState.languageData.of(() => [{ autocomplete }]);
    const extensions = createMemo<Extension>(() => {
      const kind = serverKindFor(interpreter());
      if (kind) return [remote, frames[kind](), attached[kind]()?.cellExtension(key, id) ?? []];
      if (interpreter() === "spark.sql") return [remote, sparkTables()];
      return languageFor(interpreter()) === "sql" ? [remote, tables()] : remote;
    });
    return { interpreter, extensions, focus: () => setFocused(id) };
  }

  return {
    editor,
    workspace,
    menu: () => [
      ...SERVER_KINDS.map(kind => {
        const phase = installing() === kind ? "Setting Up" : serverState(kind)?.phase;
        const action = phase === "Active" || phase === "Failed" ? "Restart" : "Set Up";
        return {
          label: `${action} ${labels[kind]}${phase ? ` (${phase})` : ""}`,
          disabled: busy(),
          onClick: () => void install(kind),
        };
      }),
      { label: `Spark Version: ${sparkVersion()}`, disabled: busy(), onClick: () => void chooseVersion() },
    ],
  };
}
