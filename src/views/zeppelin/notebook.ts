import type { Accessor } from "solid-js";
import type { EditorHandle } from "../../components/CodeEditor";
import type { LiveSession } from "../../zeppelin/live";
import type { ZeppelinNote, ZeppelinParagraph } from "../../zeppelin/types";

export type NoteChange = ZeppelinNote | null | ((current: ZeppelinNote | null) => ZeppelinNote | null);

/** The open note, for the modules that handle one part of its behavior. */
export interface Notebook {
  noteId: string;
  tabKey: string;
  connectionId: string;
  api: <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
  note: Accessor<ZeppelinNote | null>;
  setNote: (next: NoteChange) => void;
  /** The cells with the changes of their settings that are not saved yet. */
  cells: Accessor<ZeppelinParagraph[]>;
  ids: Accessor<string[]>;
  cell: (pid: string) => ZeppelinParagraph | undefined;
  editor: (pid: string) => EditorHandle | undefined;
  patchCell: (change: Partial<ZeppelinParagraph> & { id: string }) => void;
  select: (pid: string) => void;
  /** Reads the note from the server again. */
  reload: () => void;
  /** The live connection, if there is one now. */
  session: () => LiveSession | null;
  isDisposed: () => boolean;
  /** A read is too old when this number changed after its start. */
  readRevision: () => number;
  dropOlderReads: () => void;
  /** Gives true when the error needs no message, for example after another client removed the cell. */
  handleError: (pid: string, error: unknown) => boolean;
}
