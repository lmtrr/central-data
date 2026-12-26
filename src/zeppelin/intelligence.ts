import { EditorState, type Extension } from "@codemirror/state";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { sqlTables } from "../editor/sqlCompletion";
import { sqlDiagnostics } from "../editor/sqlDiagnostics";
import { SERVER_KINDS, serverKindFor, type ServerKind } from "../lsp/languages";
import { notebookServer, registerCellRevealer, serverState, watchServer } from "../lsp/service";
import { frameColumns } from "./frameColumns";
import { interpreterCompletion } from "./interpreterCompletion";
import { sqlCatalog, tablesMadeIn } from "./sqlCatalog";
import { languageFor } from "./languages";
import { interpreterResolver, type InterpreterResolver } from "./interpreters";
import type { LiveSession } from "./live";
import type { ZeppelinNote } from "./types";
import { isSettingUp } from "./serverSetup";
import { sparkWorkspace } from "./workspace";
import { workspaceCatalog } from "./workspaceCatalog";

interface Options {
  /** The key of the note in the storage and in the language servers. */
  key: string;
  note: () => ZeppelinNote | null;
  live: () => LiveSession | null;
  write: (id: string, text: string) => void;
  /** Makes the editor of a cell that is not near the viewport. */
  reveal: (id: string) => Promise<void>;
  resolver?: () => InterpreterResolver;
  /** Gives the default group that a run uses now, or undefined while the app does not know it. */
  runGroup?: () => string | null | undefined;
}

/** Gives the completion and the warnings for the cells of a note. */
export function notebookIntelligence({ key, note, live, write, reveal, resolver, runGroup }: Options) {
  const resolve = resolver ?? (() => interpreterResolver(note()?.defaultInterpreterGroup, null));
  const [requested, setRequested] = createSignal<Partial<Record<ServerKind, boolean>>>({});
  const attached = {
    python: createMemo(() => requested().python ? serverState("python")?.server : undefined),
    scala: createMemo(() => requested().scala ? serverState("scala")?.server : undefined),
  };
  const [focused, setFocused] = createSignal<string>();
  const cells = createMemo(() => {
    const interpreterOf = resolve();
    return (note()?.paragraphs ?? []).map(({ id, text }) => ({ id, text: text ?? "", interpreter: interpreterOf(text) }));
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
  const workspace = sparkWorkspace(key, finished, resolve, runGroup);
  const frameHints = (kind: ServerKind) => createMemo(() => {
    const autocomplete = frameColumns(workspace.verified(), kind, workspace.interpreter);
    return EditorState.languageData.of(() => [{ autocomplete }]);
  });
  const frames = { python: frameHints("python"), scala: frameHints("scala") };
  const catalog = createMemo(() => sqlCatalog(workspace.invalid() ? [] : workspace.verified(), workspace.interpreter));
  const tables = createMemo(() => sqlTables(names(), catalog().columns, catalog().functions, catalog().relations));
  const sparkTables = createMemo(() => {
    const spark = workspace.invalid() ? [] : workspace.verified().filter(p => workspace.interpreter(p) === "spark.sql");
    const { columns, functions, relations } = workspaceCatalog(sqlCatalog(spark, workspace.interpreter), workspace, names());
    return [sqlTables(names(), columns, functions, relations), sqlDiagnostics(columns, workspace.listed())];
  });
  const active = createMemo(() => serverKindFor(byId().get(focused() ?? "")?.interpreter));

  createEffect(() => {
    const kind = active();
    if (!kind || isSettingUp(kind)) return;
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

  return { editor, workspace };
}
