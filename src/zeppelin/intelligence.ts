import { EditorState, type Extension } from "@codemirror/state";
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { sqlTables } from "../editor/sqlCompletion";
import { SERVER_KINDS, serverKindFor, type ServerKind } from "../lsp/languages";
import { installServer, lspStatus, notebookServer, registerCellRevealer, type NotebookServer } from "../lsp/service";
import { endTask, reportError, reportSuccess, startTask, updateTask } from "../status";
import { interpreterCompletion, sqlCatalog, tablesMadeIn } from "./completion";
import { languageFor, parseInterpreter } from "./helpers";
import type { LiveSession } from "./live";
import type { ZeppelinNote } from "./types";

const labels = { python: "Python / PySpark", scala: "Scala / Spark" };
const [installing, setInstalling] = createSignal<ServerKind | null>(null);
const [installed, setInstalled] = createSignal<ServerKind | null>(null, { equals: false });

async function install(kind: ServerKind) {
  if (installing()) return;
  const label = `Installing ${labels[kind]}`;
  const task = startTask(label);
  setInstalling(kind);
  try {
    if (!(await lspStatus(kind)).installed) {
      await installServer(kind, line => updateTask(task, { label: `${label}: ${line}` }));
    }
    setInstalled(kind);
    reportSuccess(`${labels[kind]} language server installed`);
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
) {
  const [servers, setServers] = createSignal<Partial<Record<ServerKind, NotebookServer>>>({});
  const [focused, setFocused] = createSignal<string>();
  const cells = createMemo(() => {
    const n = note();
    return (n?.paragraphs ?? []).map(({ id, text }) => ({
      id, text: text ?? "", interpreter: parseInterpreter(text) ?? n?.defaultInterpreterGroup ?? null,
    }));
  }, [], { equals: (a, b) => a.length === b.length && a.every((c, i) =>
    c.id === b[i].id && c.text === b[i].text && c.interpreter === b[i].interpreter) });
  const byId = createMemo(() => new Map(cells().map(c => [c.id, c])));
  const names = createMemo(() => tablesMadeIn(cells().map(c => c.text)));
  const finished = createMemo(() => note()?.paragraphs.filter(p => p.status === "FINISHED") ?? [], [], {
    equals: (a, b) => a.length === b.length && a.every((p, i) => p.text === b[i].text && p.results === b[i].results),
  });
  const defaultInterpreter = createMemo(() => note()?.defaultInterpreterGroup);
  const catalog = createMemo(() => sqlCatalog(finished(), defaultInterpreter()));
  const tables = createMemo(() => sqlTables(names(), catalog().columns, catalog().functions));
  const active = createMemo(() => serverKindFor(byId().get(focused() ?? "")?.interpreter));

  createEffect(() => {
    const kind = active();
    installed();
    if (!kind || servers()[kind]) return;
    let cancelled = false;
    onCleanup(() => { cancelled = true; });
    void notebookServer(kind).then(server => {
      if (server && !cancelled) setServers(prev => ({ ...prev, [kind]: server }));
    });
  });

  for (const kind of SERVER_KINDS) {
    const server = createMemo(() => servers()[kind]);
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
      if (kind) return [remote, servers()[kind]?.cellExtension(key, id) ?? []];
      return languageFor(interpreter()) === "sql" ? [remote, tables()] : remote;
    });
    return { interpreter, extensions, focus: () => setFocused(id) };
  }

  return {
    editor,
    menu: () => SERVER_KINDS.map(kind => ({
      label: `${servers()[kind] ? "Active" : "Set up"}: ${labels[kind]}`,
      disabled: !!installing() || !!servers()[kind],
      onClick: () => void install(kind),
    })),
  };
}
