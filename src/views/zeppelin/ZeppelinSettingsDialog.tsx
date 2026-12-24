import { batch, createEffect, createSignal, For, Index, Match, onMount, Show, Switch } from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Minus from "lucide-solid/icons/minus";
import Plus from "lucide-solid/icons/plus";
import Power from "lucide-solid/icons/power";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import FilterInput from "../../components/FilterInput";
import Modal from "../../components/Modal";
import Tabs from "../../components/Tabs";
import { statusLabel } from "../../format";
import TypeIcon from "../../components/TypeIcon";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import type {
  ZeppelinDependency, ZeppelinInterpreterProperty, ZeppelinInterpreterSetting,
  ZeppelinNote, ZeppelinPropertyValue, ZeppelinRepository,
} from "../../zeppelin/types";
import { groupsFromSettings, type InterpreterGroup } from "../../zeppelin/interpreters";
import { restartInterpreter } from "../../zeppelin/restart";
import { applyToBaseline, bindingRows, isNewId, planChanges, type PlanOp } from "../../zeppelin/settings";
import { reportError } from "../../status";
import { confirmDialog, confirmDiscard, promptDialog } from "../../dialogs";

interface Props {
  conn: Connection;
  note: ZeppelinNote | null;
  noteId: string;
  /** The live connection gives these to each user. Only an administrator can load the settings. */
  groups: InterpreterGroup[] | null;
  onClose: () => void;
}

const TABS = ["Interpreter bindings", "Dependencies", "Interpreter settings", "Repository settings"] as const;
type Tab = (typeof TABS)[number];

interface ApplyError {
  op: string;
  message: string;
}

const MIN_PORT = 1;
const MAX_PORT = 65535;
const PORT_FAULT = `Use a port from ${MIN_PORT} to ${MAX_PORT}.`;
const OWNER_FAULT = "Add at least one owner, or turn off the permission.";

let draftCounter = 0;

const isPort = (port: number | undefined) =>
  port !== undefined && Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT;

function settingFaults({ option }: ZeppelinInterpreterSetting): string[] {
  const faults: string[] = [];
  if (option?.isExistingProcess && !isPort(option.port)) faults.push(PORT_FAULT);
  if (option?.setPermission && !option.owners?.length) faults.push(OWNER_FAULT);
  return faults;
}

function repositoryFaults({ proxy }: ZeppelinRepository): string[] {
  return proxy?.port && !isPort(proxy.port) ? [PORT_FAULT] : [];
}

function opFaults(op: PlanOp): string[] {
  switch (op.kind) {
    case "setting.create":
    case "setting.update": return settingFaults(op.setting);
    case "repo.add": return repositoryFaults(op.repository);
    default: return [];
  }
}

const parseList = (text: string) => text.split(",").map((x) => x.trim()).filter(Boolean);

const usedNameError = (name: string) => `"${name}" already exists.`;

async function askNewName(title: string, isUsed: (name: string) => boolean): Promise<string | null> {
  const answer = await promptDialog({
    title, placeholder: "Name", confirmLabel: "Add",
    problem: (name) => {
      if (!name) return "Enter a name.";
      return isUsed(name) ? usedNameError(name) : null;
    },
  });
  return answer?.trim() ?? null;
}

function CommaListInput(props: {
  values: string[];
  onChange: (values: string[]) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  let input!: HTMLInputElement;
  // The text "a," gives the same list as "a". The input keeps its text, so the user can type the comma.
  createEffect(() => {
    if (parseList(input.value).join() !== props.values.join()) input.value = props.values.join(", ");
  });
  return (
    <input ref={input} aria-label={props.label} placeholder={props.placeholder} disabled={props.disabled}
      onInput={(e) => props.onChange(parseList(e.currentTarget.value))} />
  );
}

function PropertyEditor(props: { label: string; property: ZeppelinInterpreterProperty; onChange: (value: ZeppelinPropertyValue) => void }) {
  const type = () => props.property.type ?? "string";
  const value = () => String(props.property.value ?? "");
  const inputType = () => (type() === "password" || type() === "number" ? type() : "text");
  return (
    <Switch fallback={<input aria-label={props.label} type={inputType()} value={value()} onInput={(e) => props.onChange(e.currentTarget.value)} />}>
      <Match when={type() === "checkbox"}>
        <input aria-label={props.label} type="checkbox" checked={value() === "true"}
          onChange={(e) => {
            const { checked } = e.currentTarget;
            props.onChange(typeof props.property.value === "string" ? String(checked) : checked);
          }} />
      </Match>
      <Match when={type() === "textarea"}>
        <textarea aria-label={props.label} rows={2} value={value()} onInput={(e) => props.onChange(e.currentTarget.value)} />
      </Match>
    </Switch>
  );
}

function EmptyTableRow(props: { columns: number; text: string }) {
  return <tr><td colspan={props.columns}><div class="zs-empty">{props.text}</div></td></tr>;
}

export default function ZeppelinSettingsDialog(props: Props) {
  const [tab, setTab] = createSignal<Tab>("Interpreter bindings");
  const [settings, setSettings] = createSignal<ZeppelinInterpreterSetting[]>([]);
  const [draftSettings, setDraftSettings] = createSignal<ZeppelinInterpreterSetting[]>([]);
  const [repos, setRepos] = createSignal<ZeppelinRepository[]>([]);
  const [draftRepos, setDraftRepos] = createSignal<ZeppelinRepository[]>([]);
  const [groups, setGroups] = createSignal<Record<string, ZeppelinInterpreterSetting>>({});
  const [version, setVersion] = createSignal("");
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [selectedRepoId, setSelectedRepoId] = createSignal<string | null>(null);
  const [search, setSearch] = createSignal("");
  const [repoSearch, setRepoSearch] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [addGroup, setAddGroup] = createSignal("");
  const [addName, setAddName] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [applyErrors, setApplyErrors] = createSignal<ApplyError[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");
  let title!: HTMLDivElement;
  const [proxyOpen, setProxyOpen] = createSignal(false);

  function api<T>(method: string, extra: Record<string, unknown> = {}): Promise<T> {
    return callSidecar<T>(method, { url: props.conn.url, ...connExtras(props.conn), ...extra }, props.conn.id);
  }

  async function loadAll() {
    setLoading(true);
    setLoadError("");
    try {
      const [s, g, r, v] = await Promise.all([
        api<ZeppelinInterpreterSetting[]>("zeppelin.interpreters"),
        api<Record<string, ZeppelinInterpreterSetting>>("zeppelin.interpreter.groups"),
        api<ZeppelinRepository[]>("zeppelin.repository.list"),
        api<{ version: string }>("zeppelin.version"),
      ]);
      const cloned = s.map((x) => structuredClone(x));
      setSettings(cloned);
      setDraftSettings(cloned.map((x) => structuredClone(x)));
      setGroups(g);
      const clonedRepos = r.map((x) => structuredClone(x));
      setRepos(clonedRepos);
      setDraftRepos(clonedRepos.map((x) => structuredClone(x)));
      setVersion(v.version ?? "");
      if (!selectedId() && s.length > 0) setSelectedId(s[0].id);
      if (!selectedRepoId() && r.length > 0) setSelectedRepoId(r[0].id);
      setLoaded(true);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setLoading(false);
    }
  }

  onMount(() => void loadAll());

  const bindings = () => bindingRows(
    loaded() ? groupsFromSettings(settings()) : props.groups ?? [],
    props.note?.defaultInterpreterGroup ?? null,
  );
  const showsLiveBindings = () => tab() === "Interpreter bindings" && !loaded() && !!props.groups?.length;

  const current = () => draftSettings().find((s) => s.id === selectedId()) ?? null;
  const isUnsaved = () => isNewId(current()?.id ?? "");
  const currentRepo = () => draftRepos().find((r) => r.id === selectedRepoId()) ?? null;

  function patchSetting(patch: Partial<ZeppelinInterpreterSetting>) {
    setDraftSettings((l) => l.map((s) => (s.id === selectedId() ? { ...s, ...patch } : s)));
  }
  function patchOption(patch: Record<string, unknown>) {
    const s = current();
    if (!s) return;
    patchSetting({ option: { ...(s.option ?? {}), ...patch } });
  }
  function patchRepo(patch: Partial<ZeppelinRepository>) {
    setDraftRepos((l) => l.map((r) => (r.id === selectedRepoId() ? { ...r, ...patch } : r)));
  }
  function patchRepoProxy(patch: Record<string, unknown>) {
    const r = currentRepo();
    if (!r) return;
    patchRepo({ proxy: { ...(r.proxy ?? {}), ...patch } });
  }

  function setProperty(key: string, patch: Partial<ZeppelinInterpreterProperty>) {
    const s = current();
    if (!s) return;
    patchSetting({
      properties: { ...(s.properties ?? {}), [key]: { ...(s.properties?.[key] ?? { name: key }), ...patch } },
    });
  }

  function removeProperty(key: string) {
    const s = current();
    if (!s?.properties) return;
    const next = { ...s.properties };
    delete next[key];
    patchSetting({ properties: next });
  }

  async function addProperty() {
    const name = await askNewName("New property", (n) => Object.hasOwn(current()?.properties ?? {}, n));
    if (name) setProperty(name, { name, value: "", type: "string", description: "" });
  }

  async function addRepository() {
    const id = await askNewName("New repository", (n) => draftRepos().some((r) => r.id === n));
    if (!id) return;
    setDraftRepos((l) => [...l, { id, url: "" }]);
    setSelectedRepoId(id);
  }

  function setDependency(i: number, patch: Partial<ZeppelinDependency>) {
    const s = current();
    if (!s) return;
    patchSetting({
      dependencies: (s.dependencies ?? []).map((d, j) => (j === i ? { ...d, ...patch } : d)),
    });
  }

  const filteredSettings = () => {
    const q = search().trim().toLowerCase();
    return draftSettings().filter((s) => !q || s.name.toLowerCase().includes(q));
  };
  const filteredRepos = () => {
    const q = repoSearch().trim().toLowerCase();
    return draftRepos().filter((r) => !q || r.id.toLowerCase().includes(q));
  };

  const depRows = () =>
    draftSettings().flatMap((s) =>
      (s.dependencies ?? []).map((d) => ({
        artifact: d.groupArtifactVersion,
        excludes: (d.exclusions ?? []).join(", "),
        from: s.name,
        settingId: s.id,
      })));

  function addSetting() {
    const g = groups()[addGroup()];
    const name = addName().trim();
    if (!g || !name) return;
    if (draftSettings().some((s) => s.name === name)) return reportError(usedNameError(name));
    const props: Record<string, ZeppelinInterpreterProperty> = {};
    for (const [k, v] of Object.entries(g.properties ?? {})) {
      props[k] = { name: v.name ?? k, value: v.value ?? v.defaultValue ?? "", type: v.type ?? "string", description: v.description ?? "" };
    }
    const setting: ZeppelinInterpreterSetting = {
      id: `draft:${draftCounter++}`,
      name,
      group: g.group ?? g.id ?? addGroup(),
      properties: props,
      dependencies: structuredClone(g.dependencies ?? []),
      option: structuredClone(g.option ?? { perNote: "shared", perUser: "shared" }),
      interpreterGroup: structuredClone(g.interpreterGroup ?? []),
    };
    setDraftSettings((l) => [...l, setting]);
    setSelectedId(setting.id);
    setAdding(false);
  }

  const restartSetting = (id: string) => restartInterpreter(api, id, props.noteId);

  function describe(op: PlanOp): string {
    switch (op.kind) {
      case "setting.delete": return `Cannot remove the interpreter "${settings().find((s) => s.id === op.id)?.name ?? op.id}"`;
      case "setting.update":
      case "setting.create": return `Cannot save the interpreter "${op.setting.name}"`;
      case "repo.delete": return `Cannot remove the repository "${op.id}"`;
      case "repo.add": return `Cannot save the repository "${op.repository.id}"`;
    }
  }

  function recordSuccess(op: PlanOp) {
    const next = applyToBaseline({ settings: settings(), repositories: repos() }, op);
    setSettings(next.settings);
    setRepos(next.repositories);
  }

  // Returns undefined if the list has no new setting with this name, or if the request fails.
  async function findCreatedId(name: string): Promise<string | undefined> {
    const known = new Set(settings().map((s) => s.id));
    const list = await api<ZeppelinInterpreterSetting[]>("zeppelin.interpreters").catch(() => []);
    return list.find((s) => s.name === name && !known.has(s.id))?.id;
  }

  // The draft gets the id of the server. If the id stays unknown, the draft id marks the setting as created.
  async function createSetting(draft: ZeppelinInterpreterSetting) {
    const created = await api<{ id?: string } | null>("zeppelin.interpreter.setting.create", { setting: draft });
    const id = created?.id ?? await findCreatedId(draft.name) ?? draft.id;
    batch(() => {
      setDraftSettings((l) => l.map((s) => (s.id === draft.id ? { ...s, id } : s)));
      if (selectedId() === draft.id) setSelectedId(id);
      recordSuccess({ kind: "setting.create", setting: { ...draft, id } });
    });
  }

  async function addRepoOnServer(repository: ZeppelinRepository) {
    await api("zeppelin.repository.add", { repository });
    recordSuccess({ kind: "repo.add", repository });
  }

  async function restoreRepo(original: ZeppelinRepository | undefined) {
    if (!original || repos().some((r) => r.id === original.id)) return;
    try { await addRepoOnServer(original); } catch { /* best effort */ }
  }

  async function applyOp(op: PlanOp): Promise<void> {
    switch (op.kind) {
      case "setting.delete": await api("zeppelin.interpreter.setting.delete", { settingId: op.id }); break;
      case "setting.update": await api("zeppelin.interpreter.setting.update", { settingId: op.id, setting: op.setting }); break;
      case "setting.create": await createSetting(op.setting); return;
      case "repo.delete": await api("zeppelin.repository.delete", { repositoryId: op.id }); break;
      case "repo.add": await addRepoOnServer(op.repository); return;
    }
    recordSuccess(op);
  }

  const changes = () => planChanges(
    { settings: settings(), repositories: repos() },
    { settings: draftSettings(), repositories: draftRepos() },
  );
  const hasChanges = () => changes().length > 0;

  async function refresh() {
    if (loading()) return;
    if (hasChanges() && !await confirmDiscard()) return;
    await loadAll();
  }

  function retry() {
    // The banner with the button goes away, and the keys of the dialog work only with the focus in it.
    title.focus();
    void refresh();
  }

  async function removeSetting() {
    const s = current();
    if (!s || !await confirmDialog({
      title: `Remove interpreter setting "${s.name}"?`,
      message: "Its running cells stop when you save the changes.",
      confirmLabel: "Remove", danger: true,
    })) return;
    setDraftSettings((l) => l.filter((x) => x.id !== s.id));
    setSelectedId(draftSettings()[0]?.id ?? null);
    // The button is disabled now, and the keys of the dialog work only with the focus in it.
    if (!current()) title.focus();
  }

  async function removeRepository() {
    const r = currentRepo();
    if (!r || !await confirmDialog({ title: `Remove repository "${r.id}"?`, confirmLabel: "Remove", danger: true })) return;
    setDraftRepos((l) => l.filter((x) => x.id !== r.id));
    setSelectedRepoId(draftRepos()[0]?.id ?? null);
    if (!currentRepo()) title.focus();
  }

  // The server restarts an interpreter after each change of its settings.
  function confirmRestart(ops: PlanOp[]): Promise<boolean> {
    const names = ops.flatMap((op) => (op.kind === "setting.update" ? [`"${op.setting.name}"`] : []));
    if (!names.length) return Promise.resolve(true);
    const isOne = names.length === 1;
    return confirmDialog({
      title: `Restart the interpreter${isOne ? "" : "s"} ${names.join(", ")}?`,
      message: "Zeppelin restarts an interpreter after a change of its settings. "
        + "Its running cells stop, and the notes that use it lose their variables.",
      confirmLabel: "Save and restart", danger: true,
    });
  }

  async function onOk() {
    const ops = changes();
    if (ops.length === 0) { props.onClose(); return; }
    const faults = ops.flatMap((op) => opFaults(op).map((message) => ({ op: describe(op), message })));
    setApplyErrors(faults);
    if (faults.length > 0) return;
    if (!await confirmRestart(ops)) return;
    setBusy(true);
    const errors: ApplyError[] = [];
    const reposBefore = repos();
    for (const op of ops) {
      try {
        await applyOp(op);
      } catch (e) {
        errors.push({ op: describe(op), message: String(e) });
        if (op.kind === "repo.add") await restoreRepo(reposBefore.find((r) => r.id === op.repository.id));
      }
    }
    setBusy(false);
    setApplyErrors(errors);
    if (errors.length === 0) props.onClose();
  }

  return (
    <Modal class="zep-settings" label="Zeppelin settings" onClose={props.onClose}
      busy={busy()} hasChanges={hasChanges}>
      {/* The title takes the first focus, so no tab has a focus ring before the user presses Tab. */}
      <div ref={title} class="modal-title" tabIndex={-1} autofocus>
        <TypeIcon type={props.conn.type} /> Zeppelin settings <span class="zs-conn">{props.conn.name}</span>
      </div>
      <Tabs tabs={TABS} active={tab()} onSelect={setTab} />
      <Show when={loadError() && !showsLiveBindings()}>
        <div class="error-banner"><span class="msg">{loadError()}</span><button onClick={retry}>Retry</button></div>
      </Show>
      <div class="zs-body">
        <Show when={!loaded() && loading() && !showsLiveBindings()}><div class="nothing">Loading…</div></Show>
        <Show when={showsLiveBindings() || (loaded() && tab() === "Interpreter bindings")}>
          <p class="zs-info">
            Every interpreter of the server is available to every note.
            The default interpreter runs the cells that do not name an interpreter.
            To change it, select the interpreter name in the header of a cell.
          </p>
          <table class="zs-table">
            <colgroup><col style={{ width: "64px" }} /><col style={{ width: "64px" }} /><col /></colgroup>
            <thead><tr><th>Restart</th><th>Default</th><th>Name</th></tr></thead>
            <tbody>
              {/* A row keeps its element and its focus when the loaded settings replace the live interpreters. */}
              <Index each={bindings()}
                fallback={<EmptyTableRow columns={3} text="No interpreters" />}>
                {(r) => (
                  <tr>
                    <td>
                      <button class="icon-btn" title={`Restart ${r().name} for this note`}
                        onClick={() => void restartSetting(r().id)}>
                        <Power size={13} />
                      </button>
                    </td>
                    <td><Show when={r().isDefault}><Check size={13} role="img" aria-label="Default" /></Show></td>
                    <td>
                      {r().name}
                      <span class="zs-tags"> {r().interpreters.join(", ")}</span>
                    </td>
                  </tr>
                )}
              </Index>
            </tbody>
          </table>
        </Show>
        <Show when={loaded() && tab() === "Dependencies"}>
          <p class="zs-info">Server: Zeppelin {version()}</p>
          <table class="zs-table">
            <thead><tr><th>Artifact</th><th>Exclusions</th><th>From</th></tr></thead>
            <tbody>
              <For each={depRows()} fallback={<EmptyTableRow columns={3} text="No dependencies" />}>
                {(d) => (
                  <tr>
                    <td title={d.artifact}>{d.artifact}</td>
                    <td title={d.excludes}>{d.excludes}</td>
                    <td title={d.from}>
                      <a href="#" onClick={(e) => {
                        e.preventDefault();
                        setSelectedId(d.settingId);
                        setTab("Interpreter settings");
                      }}>{d.from}</a>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
        <Show when={loaded() && tab() === "Interpreter settings"}>
          <div class="zs-split">
            <div class="zs-left">
              <div class="zs-toolbar">
                <button class="icon-btn" title="Refresh" disabled={busy()} onClick={() => void refresh()}><RefreshCw size={13} /></button>
                <button class="icon-btn" title="Add" onClick={() => { setAdding(true); setAddGroup(Object.keys(groups())[0] ?? ""); setAddName(""); }}><Plus size={13} /></button>
                <button class="icon-btn" title="Remove" disabled={!current()} onClick={() => void removeSetting()}><Minus size={13} /></button>
                <button class="icon-btn" title={isUnsaved() ? "Save the setting before a restart" : "Restart"}
                  disabled={!current() || isUnsaved()} onClick={() => void restartSetting(current()!.id)}><Power size={13} /></button>
                <FilterInput class="zs-search" placeholder="Search" value={search()} onChange={setSearch} />
              </div>
              <div class="zs-list">
                <For each={filteredSettings()} fallback={<div class="zs-empty">{search().trim() ? "No settings match" : "No settings"}</div>}>
                  {(s) => (
                    <button class={`zs-item ${s.id === selectedId() ? "active" : ""}`} aria-current={s.id === selectedId()} onClick={() => setSelectedId(s.id)}>
                      {s.name}
                      <Show when={s.group !== s.name}><span class="zs-group">{s.group}</span></Show>
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div class="zs-right">
              <Show when={current()} fallback={<Show when={draftSettings().length > 0}><div class="zs-empty">Select a setting</div></Show>}>
                {(s) => (
                  <>
                    <div class="zs-row">
                      <label class="zs-field"><span>Name</span>
                        <input value={s().name} onInput={(e) => patchSetting({ name: e.currentTarget.value })} />
                      </label>
                      <span class={`zs-chip ${s().status === "ERROR" ? "error" : s().status === "DOWNLOADING" ? "warn" : "ready"}`}>
                        {statusLabel(s().status ?? "READY")}
                      </span>
                    </div>
                    <div class="zs-row zs-tagrow">
                      <For each={s().interpreterGroup ?? []}>
                        {(i) => <span class="zs-tag">%{i.name}</span>}
                      </For>
                    </div>
                    <div class="zs-row">
                      <span class="zs-label">Instantiation</span>
                      per note
                      <select aria-label="Instantiation per note" value={s().option?.perNote ?? "shared"}
                        onChange={(e) => patchOption({ perNote: e.currentTarget.value })}>
                        <For each={["shared", "scoped", "isolated"]}>{(o) => <option value={o}>{o}</option>}</For>
                      </select>
                      per user
                      <select aria-label="Instantiation per user" value={s().option?.perUser ?? "shared"}
                        onChange={(e) => patchOption({ perUser: e.currentTarget.value })}>
                        <For each={["shared", "scoped", "isolated"]}>{(o) => <option value={o}>{o}</option>}</For>
                      </select>
                    </div>
                    <div class="zs-row">
                      <label class="zs-check">
                        <input type="checkbox" checked={s().option?.setPermission ?? false}
                          onChange={(e) => patchOption({ setPermission: e.currentTarget.checked })} />
                        Set permission
                      </label>
                      <CommaListInput label="Owners" placeholder="Owners, separated by commas"
                        disabled={!(s().option?.setPermission ?? false)}
                        values={s().option?.owners ?? []}
                        onChange={(owners) => patchOption({ owners })} />
                    </div>
                    <div class="zs-row">
                      <label class="zs-check">
                        <input type="checkbox" checked={s().option?.isExistingProcess ?? false}
                          onChange={(e) => patchOption({ isExistingProcess: e.currentTarget.checked })} />
                        Connect to an existing process
                      </label>
                      <input aria-label="Host" placeholder="Host" disabled={!(s().option?.isExistingProcess ?? false)}
                        value={s().option?.host ?? ""} onInput={(e) => patchOption({ host: e.currentTarget.value })} />
                      <input aria-label="Port" placeholder="Port" type="number" min={MIN_PORT} max={MAX_PORT} disabled={!(s().option?.isExistingProcess ?? false)}
                        value={s().option?.port && s().option!.port! > 0 ? String(s().option!.port) : ""}
                        onInput={(e) => patchOption({ port: Number(e.currentTarget.value) || -1 })} />
                    </div>
                    <div class="zs-subhead">Properties
                      <button class="icon-btn" title="Add property" onClick={() => void addProperty()}><Plus size={12} /></button>
                    </div>
                    <div class="zs-props-wrap">
                      <table class="zs-table zs-props">
                        <colgroup>
                          <col class="c-name" /><col class="c-value" /><col class="c-type" /><col /><col class="c-act" />
                        </colgroup>
                        <thead><tr><th>Name</th><th>Value</th><th>Type</th><th>Description</th><th /></tr></thead>
                        <tbody>
                          <For each={Object.keys(s().properties ?? {})} fallback={<EmptyTableRow columns={5} text="No properties" />}>
                            {(key) => {
                              const p = () => s().properties?.[key] ?? {};
                              return (
                                <tr>
                                  <td title={p().name ?? key}>{p().name ?? key}</td>
                                  <td title={String(p().value ?? "")}>
                                    <PropertyEditor label={p().name ?? key} property={p()} onChange={(value) => setProperty(key, { value })} />
                                  </td>
                                  <td title={p().type ?? "string"}>{p().type ?? "string"}</td>
                                  <td title={p().description ?? ""}>{p().description ?? ""}</td>
                                  <td><button class="icon-btn" title="Remove property" onClick={() => removeProperty(key)}><Minus size={12} /></button></td>
                                </tr>
                              );
                            }}
                          </For>
                        </tbody>
                      </table>
                    </div>
                    <div class="zs-subhead">Dependencies
                      <button class="icon-btn" title="Add dependency" onClick={() => patchSetting({
                        dependencies: [...(s().dependencies ?? []), { groupArtifactVersion: "", exclusions: [] }],
                      })}><Plus size={12} /></button>
                    </div>
                    <div class="zs-deps-wrap">
                      <table class="zs-table">
                        <colgroup><col /><col /><col class="c-act" /></colgroup>
                        <thead><tr><th>Artifact</th><th>Exclusions</th><th /></tr></thead>
                        <tbody>
                          <Index each={s().dependencies ?? []} fallback={<EmptyTableRow columns={3} text="No dependencies" />}>
                            {(d, i) => (
                              <tr>
                                <td>
                                  <input aria-label="Artifact" placeholder="group:artifact:version" value={d().groupArtifactVersion}
                                    onInput={(e) => setDependency(i, { groupArtifactVersion: e.currentTarget.value })} />
                                </td>
                                <td>
                                  <CommaListInput label="Exclusions" values={d().exclusions ?? []}
                                    onChange={(exclusions) => setDependency(i, { exclusions })} />
                                </td>
                                <td><button class="icon-btn" title="Remove dependency" onClick={() => patchSetting({
                                  dependencies: (s().dependencies ?? []).filter((_, j) => j !== i),
                                })}><Minus size={12} /></button></td>
                              </tr>
                            )}
                          </Index>
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </Show>
            </div>
          </div>
        </Show>
        <Show when={loaded() && tab() === "Repository settings"}>
          <div class="zs-split">
            <div class="zs-left">
              <div class="zs-toolbar">
                <button class="icon-btn" title="Refresh" disabled={busy()} onClick={() => void refresh()}><RefreshCw size={13} /></button>
                <button class="icon-btn" title="Add" onClick={() => void addRepository()}><Plus size={13} /></button>
                <button class="icon-btn" title="Remove" disabled={!currentRepo()} onClick={() => void removeRepository()}><Minus size={13} /></button>
                <FilterInput class="zs-search" placeholder="Search" value={repoSearch()} onChange={setRepoSearch} />
              </div>
              <div class="zs-list">
                <For each={filteredRepos()} fallback={<div class="zs-empty">{repoSearch().trim() ? "No repositories match" : "No repositories"}</div>}>
                  {(r) => (
                    <button class={`zs-item ${r.id === selectedRepoId() ? "active" : ""}`} aria-current={r.id === selectedRepoId()} onClick={() => setSelectedRepoId(r.id)}>
                      {r.id}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div class="zs-right">
              <Show when={currentRepo()} fallback={<Show when={draftRepos().length > 0}><div class="zs-empty">Select a repository</div></Show>}>
                {(r) => (
                  <>
                    <label class="zs-row zs-field"><span>ID</span><input value={r().id} disabled /></label>
                    <label class="zs-row zs-field"><span>URL</span>
                      <input value={r().url ?? ""} onInput={(e) => patchRepo({ url: e.currentTarget.value })} /></label>
                    <label class="zs-row zs-field"><span>User name</span>
                      <input value={r().username ?? ""} onInput={(e) => patchRepo({ username: e.currentTarget.value })} /></label>
                    <label class="zs-row zs-field"><span>Password</span>
                      <input type="password" value={r().password ?? ""} onInput={(e) => patchRepo({ password: e.currentTarget.value })} /></label>
                    <button class={`zs-collapser ${proxyOpen() ? "open" : ""}`} onClick={() => setProxyOpen(!proxyOpen())}>
                      <ChevronRight size={13} class="disclosure" /> Proxy settings (optional)
                    </button>
                    <Show when={proxyOpen()}>
                      <label class="zs-row zs-field"><span>Protocol</span>
                        <input value={r().proxy?.protocol ?? ""} onInput={(e) => patchRepoProxy({ protocol: e.currentTarget.value })} /></label>
                      <label class="zs-row zs-field"><span>Host</span>
                        <input value={r().proxy?.host ?? ""} onInput={(e) => patchRepoProxy({ host: e.currentTarget.value })} /></label>
                      <label class="zs-row zs-field"><span>Port</span>
                        <input type="number" min={MIN_PORT} max={MAX_PORT} value={r().proxy?.port ? String(r().proxy!.port) : ""}
                          onInput={(e) => patchRepoProxy({ port: Number(e.currentTarget.value) || undefined })} /></label>
                      <label class="zs-row zs-field"><span>User name</span>
                        <input value={r().proxy?.login ?? ""} onInput={(e) => patchRepoProxy({ login: e.currentTarget.value })} /></label>
                      <label class="zs-row zs-field"><span>Password</span>
                        <input type="password" value={r().proxy?.password ?? ""} onInput={(e) => patchRepoProxy({ password: e.currentTarget.value })} /></label>
                    </Show>
                  </>
                )}
              </Show>
            </div>
          </div>
        </Show>
      </div>
      <Show when={adding()}>
        <form class="zs-add" onSubmit={(e) => { e.preventDefault(); addSetting(); }}>
          <select aria-label="Interpreter group" value={addGroup()} onChange={(e) => setAddGroup(e.currentTarget.value)}>
            <For each={Object.keys(groups())}>{(g) => <option value={g}>{g}</option>}</For>
          </select>
          <input ref={(el) => onMount(() => el.focus())} placeholder="Setting name" value={addName()} onInput={(e) => setAddName(e.currentTarget.value)} />
          <button type="submit" disabled={!addName().trim()}>Add</button>
          <button type="button" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      </Show>
      <div class="zs-footer">
        <Show when={busy()}><span class="zs-progress">Applying changes…</span></Show>
        <Show when={applyErrors().length > 0}>
          <div class="zs-errors">
            <For each={applyErrors()}>{(e) => <div>{e.op}: {e.message}</div>}</For>
          </div>
        </Show>
        <span class="zs-spacer" />
        <button disabled={busy()} onClick={() => props.onClose()}>Cancel</button>
        <button class="primary" disabled={busy() || !loaded()} onClick={() => void onOk()}>Save</button>
      </div>
    </Modal>
  );
}
