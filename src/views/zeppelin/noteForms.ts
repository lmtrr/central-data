import { batch, createEffect, createMemo, createSignal, on, type Accessor, type Setter } from "solid-js";
import { reportError } from "../../status";
import {
  noteFormCell, notePasswordNames, sameValue, serverValue, type formEdits, type FormValues,
} from "../../zeppelin/forms";
import type { LiveSession } from "../../zeppelin/live";
import type { ZeppelinNote, ZeppelinParagraph } from "../../zeppelin/types";
import { LIVE_CLOSED } from "./messages";

type NoteFormState = Pick<ZeppelinNote, "noteParams" | "noteForms">;

interface ChangedValue {
  name: string;
  before: unknown;
  saved: unknown;
}

interface SavedValue {
  /** All the values that the app replaced during the run. */
  replaced: unknown[];
  saved: unknown;
}

const isReplaced = ({ replaced }: SavedValue, value: unknown) => replaced.some(old => sameValue(old, value));

interface Options {
  noteId: string;
  note: Accessor<ZeppelinNote | null>;
  setNote: Setter<ZeppelinNote | null>;
  /** The code of all cells. It shows which forms are passwords. */
  code: Accessor<string>;
  edits: ReturnType<typeof formEdits>;
  runningCount: Accessor<number>;
  session: () => LiveSession | null;
  isDisposed: () => boolean;
  /** Makes the answers to the reads from before a change old. */
  dropOlderReads: () => void;
}

/** The form values that all cells of a note share. */
export function createNoteForms({ noteId, note, setNote, code, edits, runningCount, session, isDisposed, dropOlderReads }: Options) {
  const noteForms = createMemo(() => note()?.noteForms);
  const noteParams = createMemo(() => note()?.noteParams);
  const passwords = createMemo<ReadonlySet<string>>(known => notePasswordNames(noteForms(), code(), known), new Set());
  // During a save, an edit is compared with the sent values. Thus the user can go back to the old value.
  const [sentParams, setSentParams] = createSignal<FormValues>();
  let sentParamsArrived = false;
  const cell = createMemo(() =>
    noteFormCell(noteId, { params: sentParams() ?? noteParams(), forms: noteForms() }, code(), passwords()));
  // At the end of a cell, Zeppelin puts back the values of the note from the start of that cell.
  const savedDuringRun = new Map<string, SavedValue>();
  let lastSave = Promise.resolve(true);

  createEffect(on(runningCount, (count, previous = 0) => {
    if (count < previous) repairAfterRun();
  }));
  createEffect(() => {
    if (!sentParams()) forgetReplacedValues(cell());
  });

  function takeChange(change: NoteFormState) {
    // A read that started before the change can have the old values.
    dropOlderReads();
    const params = change.noteParams ?? {};
    const sent = sentParams();
    if (sent && Object.entries(sent).every(([name, value]) => sameValue(params[name], value))) sentParamsArrived = true;
    batch(() => {
      setNote(n => n && { ...n, ...change });
      // During a save, a broadcast can have the values from before the save. Only the reply can drop an edit.
      if (sent) return;
      forgetTypedValues(params);
      edits.accepted(cell(), params);
    });
  }

  function changedValues(params: FormValues): ChangedValue[] {
    return Object.entries(params)
      .map(([name, saved]) => ({ name, before: serverValue(cell(), name), saved }))
      .filter(({ before, saved }) => !sameValue(before, saved));
  }

  function rememberSavedValues(changed: ChangedValue[]) {
    for (const { name, before, saved } of changed) {
      const known = savedDuringRun.get(name) ?? { replaced: [], saved };
      const replaced = isReplaced(known, before) ? known.replaced : [...known.replaced, before];
      savedDuringRun.set(name, { replaced, saved });
    }
  }

  /** A value that the app did not save and did not replace is the change of another client. */
  function forgetReplacedValues(state: ZeppelinParagraph) {
    for (const [name, value] of savedDuringRun) {
      const current = serverValue(state, name);
      if (!isReplaced(value, current) && !sameValue(current, value.saved)) savedDuringRun.delete(name);
    }
  }

  /** An edit ends when its value arrives. After that, only this shows that the user chose the value. */
  function forgetTypedValues(params: FormValues) {
    for (const name of savedDuringRun.keys()) {
      if (edits.isEdited(cell(), name) && sameValue(edits.value(cell(), name), params[name])) savedDuringRun.delete(name);
    }
  }

  function repairAfterRun() {
    // The old value can also come from another client after the end of the run. Then it must stay.
    const atEnd: ZeppelinParagraph = { id: noteId, settings: { params: noteParams(), forms: noteForms() } };
    lastSave = lastSave.then(() => repairSavedValues(atEnd));
  }

  async function repairSavedValues(atEnd: ZeppelinParagraph): Promise<boolean> {
    const now = cell();
    const isReverted = (name: string, value: SavedValue) => [atEnd, now]
      .map(state => serverValue(state, name))
      .every(current => isReplaced(value, current) && !sameValue(current, value.saved));
    const reverted = [...savedDuringRun].filter(([name, value]) => isReverted(name, value) && !edits.isEdited(now, name));
    // If the save fails, the value stays in the field.
    reverted.forEach(([name, { saved }]) => edits.edit(now, name, saved));
    const values = Object.fromEntries(reverted.map(([name, { saved }]) => [name, saved]));
    const repaired = !reverted.length || await send({ ...noteParams(), ...values });
    // The end of each other cell can put the old values back again.
    if (!runningCount()) savedDuringRun.clear();
    return repaired;
  }

  function takeSaved(sent: FormValues) {
    batch(() => {
      // After the broadcast of the sent values, a newer change of another client can arrive before the reply.
      if (!sentParamsArrived) takeChange({ noteParams: sent });
      edits.accepted(cell(), sent);
    });
  }

  async function send(params: FormValues | undefined): Promise<boolean> {
    if (!params) return true;
    const live = session();
    if (!live) {
      if (!isDisposed()) reportError(`The values for all cells were not saved. ${LIVE_CLOSED}`);
      return false;
    }
    const changed = changedValues(params);
    const startedDuringRun = runningCount() > 0;
    sentParamsArrived = false;
    setSentParams(params);
    try {
      await live.saveNoteParams(params);
      if (startedDuringRun || runningCount() > 0) rememberSavedValues(changed);
      takeSaved(params);
      return true;
    } catch (e) {
      if (!isDisposed()) reportError(`The values for all cells were not saved. ${e}`);
      return false;
    } finally {
      setSentParams(undefined);
    }
  }

  return {
    /** The forms in the shape of a cell. */
    cell,
    passwords,
    takeChange,
    discard: () => edits.accepted(cell(), edits.params(cell()) ?? {}),
    /** Each request replaces all values, so the requests must arrive in order. */
    save(): Promise<boolean> {
      lastSave = lastSave.then(() => send(edits.params(cell())));
      return lastSave;
    },
  };
}
