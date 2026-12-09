import { createSignal, For, onMount, Show } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import Minus from "lucide-solid/icons/minus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import RotateCw from "lucide-solid/icons/rotate-cw";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import type {
  ZeppelinDependency, ZeppelinInterpreterProperty, ZeppelinInterpreterSetting,
  ZeppelinNote, ZeppelinRepository,
} from "../../zeppelin/types";
import { bindingRows, planChanges, type PlanOp, type SettingsDraft } from "../../zeppelin/settings";
import { reportError, reportSuccess } from "../../status";
import { confirmDialog } from "../../dialogs";

interface Props {
  conn: Connection;
  note: ZeppelinNote | null;
  noteId: string;
  onClose: () => void;
}

type Tab = "bindings" | "dependencies" | "settings" | "repositories";

interface ApplyError {
  op: string;
  message: string;
}

let draftCounter = 0;

export default function ZeppelinSettingsDialog(props: Props) {
  const [tab, setTab] = createSignal<Tab>("bindings");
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
  const [proxyOpen, setProxyOpen] = createSignal(false);

  function api<T>(method: string, extra: Record<string, unknown> = {}): Promise<T> {
    return callSidecar<T>(method, { url: props.conn.url, ...connExtras(props.conn), ...extra }, props.conn.id);
  }

  async function loadAll() {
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
    } catch (e) {
      reportError(e);
    }
  }

  onMount(() => void loadAll());

  const current = () => draftSettings().find((s) => s.id === selectedId()) ?? null;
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

  function addProperty() {
    const key = `new.property.${draftCounter++}`;
    setProperty(key, { name: key, value: "", type: "string", description: "" });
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
    if (!g || !addName().trim()) return;
    const props: Record<string, ZeppelinInterpreterProperty> = {};
    for (const [k, v] of Object.entries(g.properties ?? {})) {
      props[k] = { name: v.name ?? k, value: v.value ?? v.defaultValue ?? "", type: v.type ?? "string", description: v.description ?? "" };
    }
    const setting: ZeppelinInterpreterSetting = {
      id: `draft:${draftCounter++}`,
      name: addName().trim(),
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

  async function restartSetting(id: string) {
    try {
      await api("zeppelin.interpreter.restart", { settingId: id, noteId: props.noteId });
      reportSuccess("Interpreter restarted");
    } catch (e) {
      reportError(e);
    }
  }

  function describe(op: PlanOp): string {
    switch (op.kind) {
      case "setting.delete": return `delete setting ${op.id}`;
      case "setting.update": return `update setting ${op.setting.name}`;
      case "setting.create": return `create setting ${op.setting.name}`;
      case "repo.delete": return `delete repository ${op.id}`;
      case "repo.add": return `add repository ${op.repository.id}`;
    }
  }

  async function applyOp(op: PlanOp): Promise<void> {
    switch (op.kind) {
      case "setting.delete": await api("zeppelin.interpreter.setting.delete", { settingId: op.id }); return;
      case "setting.update": await api("zeppelin.interpreter.setting.update", { settingId: op.id, setting: op.setting }); return;
      case "setting.create": await api("zeppelin.interpreter.setting.create", { setting: op.setting }); return;
      case "repo.delete": await api("zeppelin.repository.delete", { repositoryId: op.id }); return;
      case "repo.add": await api("zeppelin.repository.add", { repository: op.repository }); return;
    }
  }

  async function onOk() {
    const ops = planChanges(
      { settings: settings(), repositories: repos() },
      { settings: draftSettings(), repositories: draftRepos() },
    );
    if (ops.length === 0) { props.onClose(); return; }
    setBusy(true);
    const errors: ApplyError[] = [];
    const deletedRepos = new Map(repos().map((r) => [r.id, r]));
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      try {
        await applyOp(op);
      } catch (e) {
        errors.push({ op: describe(op), message: String(e) });
        if (op.kind === "repo.add") {
          const orig = deletedRepos.get(op.repository.id);
          if (orig) {
            try { await api("zeppelin.repository.add", { repository: orig }); } catch { /* best effort */ }
          }
        }
      }
    }
    setBusy(false);
    setApplyErrors(errors);
    if (errors.length === 0) props.onClose();
  }

  function propEditor(key: string, prop: ZeppelinInterpreterProperty) {
    const type = prop.type ?? "string";
    if (type === "checkbox") {
      return (
        <input type="checkbox" checked={prop.value === "true"}
          onChange={(e) => setProperty(key, { value: String(e.currentTarget.checked) })} />
      );
    }
    if (type === "textarea") {
      return (
        <textarea rows={2} value={prop.value ?? ""}
          onInput={(e) => setProperty(key, { value: e.currentTarget.value })} />
      );
    }
    return (
      <input
        type={type === "password" ? "password" : type === "number" ? "number" : "text"}
        value={prop.value ?? ""}
        onInput={(e) => setProperty(key, { value: e.currentTarget.value })}
      />
    );
  }

  const TABS: { id: Tab; label: string }[] = [
    { id: "bindings", label: "Interpreter Bindings" },
    { id: "dependencies", label: "Dependencies" },
    { id: "settings", label: "Interpreter Settings" },
    { id: "repositories", label: "Repository Settings" },
  ];

  return (
    <div class="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div class="modal zep-settings" role="dialog" aria-label="Dependencies and Interpreter Settings">
        <div class="zs-tabs">
          <For each={TABS}>
            {(t) => (
              <button class={`zs-tab ${tab() === t.id ? "active" : ""}`} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            )}
          </For>
        </div>
        <div class="zs-body">
          <Show when={tab() === "bindings"}>
            <p class="zs-info">
              Zeppelin 0.12 makes every interpreter available to every note.
              The note's default interpreter is shown first.
            </p>
            <table class="zs-table">
              <colgroup><col style={{ width: "64px" }} /><col style={{ width: "64px" }} /><col /></colgroup>
              <thead><tr><th>Restart</th><th>Default</th><th>Name</th></tr></thead>
              <tbody>
                <For each={bindingRows(settings(), props.note?.defaultInterpreterGroup ?? null)}>
                  {(r) => (
                    <tr>
                      <td>
                        <button class="icon-btn" title={`Restart ${r.name} for this note`}
                          onClick={() => void restartSetting(r.id)}>
                          <RotateCw size={13} />
                        </button>
                      </td>
                      <td><input type="checkbox" checked={r.isDefault} disabled readOnly /></td>
                      <td>
                        {r.isDefault ? "(default) " : ""}{r.name}
                        <span class="zs-tags"> {r.interpreters.join(", ")}</span>
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
          <Show when={tab() === "dependencies"}>
            <p class="zs-info">Server: Zeppelin {version()}</p>
            <table class="zs-table">
              <thead><tr><th>Artifact</th><th>Excludes</th><th>From</th></tr></thead>
              <tbody>
                <For each={depRows()}>
                  {(d) => (
                    <tr>
                      <td title={d.artifact}>{d.artifact}</td>
                      <td title={d.excludes}>{d.excludes}</td>
                      <td title={d.from}>
                        <a href="#" onClick={(e) => {
                          e.preventDefault();
                          setSelectedId(d.settingId);
                          setTab("settings");
                        }}>{d.from}</a>
                      </td>
                    </tr>
                  )}
                </For>
                <Show when={depRows().length === 0}>
                  <tr><td colspan={3}><div class="zs-empty">No dependencies</div></td></tr>
                </Show>
              </tbody>
            </table>
          </Show>
          <Show when={tab() === "settings"}>
            <div class="zs-split">
              <div class="zs-left">
                <div class="zs-toolbar">
                  <button class="icon-btn" title="Refresh" onClick={() => void loadAll()}><RefreshCw size={13} /></button>
                  <button class="icon-btn" title="Add" onClick={() => { setAdding(true); setAddGroup(Object.keys(groups())[0] ?? ""); setAddName(""); }}><Plus size={13} /></button>
                  <button class="icon-btn" title="Remove" onClick={async () => {
                    const s = current();
                    if (s && await confirmDialog({ title: `Remove interpreter setting "${s.name}"?`, confirmLabel: "Remove", danger: true })) {
                      setDraftSettings((l) => l.filter((x) => x.id !== s.id));
                      setSelectedId(draftSettings().find((x) => x.id !== s.id)?.id ?? null);
                    }
                  }}><Minus size={13} /></button>
                  <button class="icon-btn" title="Restart" onClick={() => { const s = current(); if (s) void restartSetting(s.id); }}><RotateCw size={13} /></button>
                  <input class="zs-search" placeholder="Search" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
                </div>
                <div class="zs-list">
                  <For each={filteredSettings()}>
                    {(s) => (
                      <div class={`zs-item ${s.id === selectedId() ? "active" : ""}`} onClick={() => setSelectedId(s.id)}>
                        {s.name}
                        <span class="zs-group">{s.group}</span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
              <div class="zs-right">
                <Show when={current()} fallback={<div class="zs-empty">Select a setting</div>}>
                  {(s) => (
                    <>
                      <div class="zs-row">
                        <label>Name</label>
                        <input value={s().name} onInput={(e) => patchSetting({ name: e.currentTarget.value })} />
                        <span class={`zs-chip ${s().status === "ERROR" ? "error" : s().status === "DOWNLOADING" ? "warn" : "ready"}`}>
                          {s().status ?? "READY"}
                        </span>
                      </div>
                      <div class="zs-row zs-tagrow">
                        <For each={s().interpreterGroup ?? []}>
                          {(i) => <span class="zs-tag">%{i.name}</span>}
                        </For>
                      </div>
                      <div class="zs-row">
                        <label>Instantiation</label>
                        per note
                        <select value={s().option?.perNote ?? "shared"}
                          onChange={(e) => patchOption({ perNote: e.currentTarget.value })}>
                          <For each={["shared", "scoped", "isolated"]}>{(o) => <option value={o}>{o}</option>}</For>
                        </select>
                        per user
                        <select value={s().option?.perUser ?? "shared"}
                          onChange={(e) => patchOption({ perUser: e.currentTarget.value })}>
                          <For each={["shared", "scoped", "isolated"]}>{(o) => <option value={o}>{o}</option>}</For>
                        </select>
                      </div>
                      <div class="zs-row">
                        <input type="checkbox" checked={s().option?.setPermission ?? false}
                          onChange={(e) => patchOption({ setPermission: e.currentTarget.checked })} />
                        <label>Set permission</label>
                        <input placeholder="owners, comma separated"
                          disabled={!(s().option?.setPermission ?? false)}
                          value={(s().option?.owners ?? []).join(", ")}
                          onInput={(e) => patchOption({ owners: e.currentTarget.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
                      </div>
                      <div class="zs-row">
                        <input type="checkbox" checked={s().option?.isExistingProcess ?? false}
                          onChange={(e) => patchOption({ isExistingProcess: e.currentTarget.checked })} />
                        <label>Connect to an existing process</label>
                        <input placeholder="Host" disabled={!(s().option?.isExistingProcess ?? false)}
                          value={s().option?.host ?? ""} onInput={(e) => patchOption({ host: e.currentTarget.value })} />
                        <input placeholder="Port" disabled={!(s().option?.isExistingProcess ?? false)}
                          value={s().option?.port && s().option!.port! > 0 ? String(s().option!.port) : ""}
                          onInput={(e) => patchOption({ port: Number(e.currentTarget.value) || -1 })} />
                      </div>
                      <div class="zs-subhead">Properties
                        <button class="icon-btn" onClick={addProperty}><Plus size={12} /></button>
                      </div>
                      <div class="zs-props-wrap">
                        <table class="zs-table zs-props">
                          <colgroup>
                            <col class="c-name" /><col class="c-value" /><col class="c-type" /><col /><col class="c-act" />
                          </colgroup>
                          <thead><tr><th>Name</th><th>Value</th><th>Type</th><th>Description</th><th></th></tr></thead>
                          <tbody>
                            <For each={Object.entries(s().properties ?? {})}>
                              {([key, p]) => (
                                <tr>
                                  <td title={p.name ?? key}>{p.name ?? key}</td>
                                  <td title={p.value ?? ""}>{propEditor(key, p)}</td>
                                  <td title={p.type ?? "string"}>{p.type ?? "string"}</td>
                                  <td title={p.description ?? ""}>{p.description ?? ""}</td>
                                  <td><button class="icon-btn" onClick={() => removeProperty(key)}><Minus size={12} /></button></td>
                                </tr>
                              )}
                            </For>
                          </tbody>
                        </table>
                      </div>
                      <div class="zs-subhead">Dependencies
                        <button class="icon-btn" onClick={() => patchSetting({
                          dependencies: [...(s().dependencies ?? []), { groupArtifactVersion: "", exclusions: [] }],
                        })}><Plus size={12} /></button>
                      </div>
                      <div class="zs-deps-wrap">
                        <table class="zs-table">
                          <colgroup><col /><col /><col class="c-act" /></colgroup>
                          <thead><tr><th>Artifact</th><th>Exclude</th><th></th></tr></thead>
                          <tbody>
                            <For each={s().dependencies ?? []}>
                              {(d, i) => (
                                <tr>
                                  <td>
                                    <input value={d.groupArtifactVersion}
                                      onInput={(e) => setDependency(i(), { groupArtifactVersion: e.currentTarget.value })} />
                                  </td>
                                  <td>
                                    <input value={(d.exclusions ?? []).join(",")}
                                      onInput={(e) => setDependency(i(), { exclusions: e.currentTarget.value.split(",").filter(Boolean) })} />
                                  </td>
                                  <td><button class="icon-btn" onClick={() => patchSetting({
                                    dependencies: (s().dependencies ?? []).filter((_, j) => j !== i()),
                                  })}><Minus size={12} /></button></td>
                                </tr>
                              )}
                            </For>
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </Show>
              </div>
            </div>
          </Show>
          <Show when={tab() === "repositories"}>
            <div class="zs-split">
              <div class="zs-left">
                <div class="zs-toolbar">
                  <button class="icon-btn" title="Refresh" onClick={() => void loadAll()}><RefreshCw size={13} /></button>
                  <button class="icon-btn" title="Add" onClick={() => {
                    const r = { id: `repo-${draftCounter++}`, url: "" };
                    setDraftRepos((l) => [...l, r]);
                    setSelectedRepoId(r.id);
                  }}><Plus size={13} /></button>
                  <button class="icon-btn" title="Remove" onClick={async () => {
                    const r = currentRepo();
                    if (r && await confirmDialog({ title: `Remove repository "${r.id}"?`, confirmLabel: "Remove", danger: true })) {
                      setDraftRepos((l) => l.filter((x) => x.id !== r.id));
                      setSelectedRepoId(draftRepos().find((x) => x.id !== r.id)?.id ?? null);
                    }
                  }}><Minus size={13} /></button>
                  <input class="zs-search" placeholder="Search" value={repoSearch()} onInput={(e) => setRepoSearch(e.currentTarget.value)} />
                </div>
                <div class="zs-list">
                  <For each={filteredRepos()}>
                    {(r) => (
                      <div class={`zs-item ${r.id === selectedRepoId() ? "active" : ""}`} onClick={() => setSelectedRepoId(r.id)}>
                        {r.id}
                      </div>
                    )}
                  </For>
                </div>
              </div>
              <div class="zs-right">
                <Show when={currentRepo()} fallback={<div class="zs-empty">Select a repository</div>}>
                  {(r) => (
                    <>
                      <div class="zs-row"><label>ID</label><input value={r().id} disabled /></div>
                      <div class="zs-row"><label>URL</label>
                        <input value={r().url ?? ""} onInput={(e) => patchRepo({ url: e.currentTarget.value })} /></div>
                      <div class="zs-row"><label>Name</label>
                        <input value={r().username ?? ""} onInput={(e) => patchRepo({ username: e.currentTarget.value })} /></div>
                      <div class="zs-row"><label>Password</label>
                        <input type="password" value={r().password ?? ""} onInput={(e) => patchRepo({ password: e.currentTarget.value })} /></div>
                      <button class={`zs-collapser ${proxyOpen() ? "open" : ""}`} onClick={() => setProxyOpen(!proxyOpen())}>
                        <ChevronRight size={13} class="disclosure" /> Proxy Settings (optional)
                      </button>
                      <Show when={proxyOpen()}>
                        <div class="zs-row"><label>Protocol</label>
                          <input value={r().proxy?.protocol ?? ""} onInput={(e) => patchRepoProxy({ protocol: e.currentTarget.value })} /></div>
                        <div class="zs-row"><label>Host</label>
                          <input value={r().proxy?.host ?? ""} onInput={(e) => patchRepoProxy({ host: e.currentTarget.value })} /></div>
                        <div class="zs-row"><label>Port</label>
                          <input value={r().proxy?.port ? String(r().proxy!.port) : ""}
                            onInput={(e) => patchRepoProxy({ port: Number(e.currentTarget.value) || undefined })} /></div>
                        <div class="zs-row"><label>Login</label>
                          <input value={r().proxy?.login ?? ""} onInput={(e) => patchRepoProxy({ login: e.currentTarget.value })} /></div>
                        <div class="zs-row"><label>Password</label>
                          <input type="password" value={r().proxy?.password ?? ""} onInput={(e) => patchRepoProxy({ password: e.currentTarget.value })} /></div>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            </div>
          </Show>
        </div>
        <Show when={adding()}>
          <div class="zs-add">
            <select value={addGroup()} onChange={(e) => setAddGroup(e.currentTarget.value)}>
              <For each={Object.keys(groups())}>{(g) => <option value={g}>{g}</option>}</For>
            </select>
            <input placeholder="Setting name" value={addName()} onInput={(e) => setAddName(e.currentTarget.value)} />
            <button onClick={addSetting}>Add</button>
            <button onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </Show>
        <div class="zs-footer">
          <Show when={busy()}><span class="zs-progress">Applying changes…</span></Show>
          <Show when={applyErrors().length > 0}>
            <div class="zs-errors">
              <For each={applyErrors()}>{(e) => <div>{e.op}: {e.message}</div>}</For>
            </div>
          </Show>
          <span class="zs-spacer" />
          <button onClick={() => props.onClose()}>Cancel</button>
          <button class="primary" disabled={busy()} onClick={() => void onOk()}>OK</button>
        </div>
      </div>
    </div>
  );
}
