import { createMemo, createSignal, onCleanup, type Accessor, type Setter } from "solid-js";
import { reportError, reportInfo } from "../../status";
import {
  changesWithDefault, groupsFromSettings, interpreterResolver, usesNoteDefault, type InterpreterGroup,
} from "../../zeppelin/interpreters";
import type { LiveSession } from "../../zeppelin/live";
import type { ZeppelinInterpreterSetting, ZeppelinNote } from "../../zeppelin/types";

export type DefaultGroup = ZeppelinNote["defaultInterpreterGroup"];

const LIVE_GROUPS_TIMEOUT_MS = 3000;
const OTHER_RUNS_READ_MS = 3000;

interface Options {
  api: <T>(method: string, params?: Record<string, unknown>) => Promise<T>;
  noteId: string;
  note: Accessor<ZeppelinNote | null>;
  setNote: Setter<ZeppelinNote | null>;
  session: () => LiveSession | null;
  isDisposed: () => boolean;
  /** Makes the answers to the reads from before a change old. */
  dropOlderReads: () => void;
}

/** The interpreters of the server, and the default interpreter of the note. Another client can change both. */
export function createNoteInterpreters({ api, noteId, note, setNote, session, isDisposed, dropOlderReads }: Options) {
  const [groups, setGroups] = createSignal<InterpreterGroup[] | null>(null, {
    // Each menu loads the groups again. The same groups must not start the analysis of all cells again.
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  let groupsRequest: Promise<void> | undefined;
  let groupsRequests = 0;
  let groupsApplied = 0;
  const defaultGroup = createMemo(() => note()?.defaultInterpreterGroup);
  const resolver = createMemo(() => interpreterResolver(defaultGroup(), groups()));
  let defaultReads = 0;
  let defaultApplied = 0;
  let defaultRead: { request: number; answer: Promise<DefaultGroup> } | undefined;
  let defaultChange: Promise<boolean> | undefined;
  // The open checks of runs. A run that ends during its check can have used a default that the app does not know yet.
  const [openRunChecks, setOpenRunChecks] = createSignal<ReadonlySet<number>>(new Set());
  let runChecks = 0;
  // The read that waits. It replaces the reads for all the runs that start during the wait.
  let otherRunsWait: { timer?: ReturnType<typeof setTimeout> } | undefined;
  let otherRunsReadAt = -Infinity;
  onCleanup(() => clearTimeout(otherRunsWait?.timer));

  async function readGroups(read: () => Promise<InterpreterGroup[]>) {
    const request = ++groupsRequests;
    const answer = await read();
    if (isDisposed() || request < groupsApplied) return;
    groupsApplied = request;
    setGroups(answer);
  }

  async function loadGroups(read: () => Promise<InterpreterGroup[]>) {
    try {
      await readGroups(read);
    } catch (e) {
      if (!isDisposed()) console.warn("Zeppelin did not give its interpreters", e);
    }
  }

  const restGroups = async () => groupsFromSettings(await api<ZeppelinInterpreterSetting[]>("zeppelin.interpreters"));

  function refreshGroups() {
    const live = session();
    groupsRequest = loadGroups(live ? () => live.interpreters() : restGroups);
  }

  async function knownGroups(): Promise<InterpreterGroup[]> {
    const known = groups();
    if (known) {
      refreshGroups();
      return known;
    }
    const slow = new Promise<void>(resolve => { setTimeout(resolve, LIVE_GROUPS_TIMEOUT_MS); });
    await Promise.race([groupsRequest, slow]);
    if (!groups()) await readGroups(restGroups).catch(async (e) => {
      // Only an administrator can use REST for this. The slow live answer can still arrive.
      await groupsRequest;
      if (!groups()) throw e;
    });
    return groups() ?? [];
  }

  function applyDefault(group: DefaultGroup) {
    if (group === defaultGroup()) return;
    // A read of the note that started earlier must not bring back the old default.
    dropOlderReads();
    setNote(n => n && { ...n, defaultInterpreterGroup: group });
  }

  /** Gives undefined when this app changed the default after the request started. */
  function takeDefault(request: number, group: DefaultGroup): DefaultGroup {
    if (isDisposed() || request < defaultApplied) return undefined;
    defaultApplied = request;
    applyDefault(group);
    return group;
  }

  async function readNote() {
    const request = ++defaultReads;
    const fresh = await api<ZeppelinNote>("zeppelin.note.get", { noteId });
    if (fresh?.id !== noteId) throw new Error("The server did not return the requested notebook.");
    return { cells: fresh.paragraphs, group: takeDefault(request, fresh.defaultInterpreterGroup) };
  }

  /** Takes only the default from the note, so a live event during the read does not matter. */
  function readDefault(): Promise<DefaultGroup> {
    // A read that started before this app changed the default can have the old default.
    if (defaultRead && defaultRead.request > defaultApplied) return defaultRead.answer;
    return startDefaultRead();
  }

  function startDefaultRead(): Promise<DefaultGroup> {
    const answer = readNote().then(({ group }) => group);
    const read = { request: defaultReads, answer };
    defaultRead = read;
    const ended = () => { if (defaultRead === read) defaultRead = undefined; };
    void answer.then(ended, ended);
    return answer;
  }

  async function updateDefault() {
    try {
      await readDefault();
    } catch (e) {
      if (!isDisposed()) console.warn("Cannot read the default interpreter of the note", e);
    }
  }

  /** Zeppelin sends no event when another client changes the default. */
  async function checkDefault(texts: string[], run: Promise<unknown>) {
    const before = defaultGroup();
    if (!before || !texts.some(usesNoteDefault)) return;
    const known = groups();
    await duringRunCheck(async () => {
      const [after] = await Promise.all([readDefault(), run]);
      tellChangedDefault(texts, before, after, known);
    });
  }

  async function duringRunCheck(read: () => Promise<unknown>) {
    const check = ++runChecks;
    setOpenRunChecks(open => new Set(open).add(check));
    try {
      await read();
    } catch (e) {
      if (!isDisposed()) console.warn("Cannot check the default interpreter of the note", e);
    } finally {
      setOpenRunChecks(open => new Set([...open].filter(other => other !== check)));
    }
  }

  /** The other client can have changed the default before it started the run. */
  function checkAfterOtherRun() {
    // The read that waits starts after this run too.
    if (!defaultGroup() || otherRunsWait) return;
    void duringRunCheck(readAfterOtherRuns);
  }

  /** Run all of another client starts many cells, and each read gets the full note. */
  async function readAfterOtherRuns() {
    const waiting: typeof otherRunsWait = {};
    otherRunsWait = waiting;
    const wait = otherRunsReadAt + OTHER_RUNS_READ_MS - performance.now();
    if (wait > 0) await new Promise<void>(resolve => { waiting.timer = setTimeout(resolve, wait); });
    // A read that is open now can have started before the run, so its answer is not enough.
    if (defaultRead) await defaultRead.answer.catch(() => undefined);
    // A change of the default in this app cancels the wait.
    if (isDisposed() || otherRunsWait !== waiting) return;
    otherRunsWait = undefined;
    otherRunsReadAt = performance.now();
    await startDefaultRead();
  }

  function tellChangedDefault(texts: string[], before: DefaultGroup, after: DefaultGroup, known: InterpreterGroup[] | null) {
    if (isDisposed() || !before || !after || !texts.some(text => changesWithDefault(text, before, after, known))) return;
    const single = known && texts.length === 1 ? interpreterResolver(after, known)(texts[0]) : null;
    reportInfo(`The default interpreter of the note is now ${after}. ` +
      (single ? `The cell ran with ${single}.` : "It applies to the cells without a full interpreter name."));
  }

  async function isSettled(texts: string[]) {
    if (!defaultChange || !texts.some(usesNoteDefault) || await defaultChange) return true;
    if (!isDisposed()) reportInfo("The run did not start, because the default interpreter of the note did not change.");
    return false;
  }

  function changeDefault(live: LiveSession, group: string) {
    // The runs that ended before this change used the old default.
    setOpenRunChecks(new Set<number>());
    clearTimeout(otherRunsWait?.timer);
    otherRunsWait = undefined;
    defaultChange = saveDefault(live, group).finally(() => { defaultChange = undefined; });
  }

  async function saveDefault(live: LiveSession, group: string): Promise<boolean> {
    let failure: unknown;
    try {
      await live.setDefaultInterpreter(group);
    } catch (e) {
      failure = e;
    }
    if (isDisposed()) return false;
    // A read that started before the change can have the old default.
    defaultApplied = ++defaultReads;
    dropOlderReads();
    if (!failure) applyDefault(group);
    // The reply can be late or missing after a successful change, so the note on the server decides.
    const checked = await readDefault().then(() => true, () => false);
    if (isDisposed()) return false;
    if (defaultGroup() === group && (checked || !failure)) return true;
    reportError(failure ?? `Zeppelin did not change the default interpreter of the note. It is ${defaultGroup()}.`);
    return false;
  }

  return {
    groups,
    defaultGroup,
    resolver,
    refreshGroups,
    knownGroups,
    readNote,
    updateDefault,
    checkDefault,
    checkAfterOtherRun,
    tellChangedDefault,
    changeDefault,
    /** Gives false when the app could not save the default that the cells need. */
    isSettled,
    isChanging: () => defaultChange !== undefined,
    /** The app can have an old default after a change of another client or during a change of this app. */
    async settle() {
      await defaultChange;
      await updateDefault();
    },
    isChecking: () => openRunChecks().size > 0,
  };
}
