import { batch, createSignal } from "solid-js";
import { connExtras } from "../../../connections/params";
import type { Connection } from "../../../connections/types";
import { callSidecar } from "../../../sidecar";
import { repositoryOfServer, repositoryRequest, type ServerRepository } from "../../../zeppelin/repositories";
import { isOldForm, oldSettingRequest, settingOfServer, type ServerSetting } from "../../../zeppelin/serverSettings";
import { applyToBaseline, isNewId, planChanges, type PlanOp } from "../../../zeppelin/settings";
import type {
  ZeppelinInterpreterProperty, ZeppelinInterpreterSetting, ZeppelinRepository,
} from "../../../zeppelin/types";
import { opFaults } from "./faults";

export interface ApplyError {
  op: string;
  message: string;
}

let draftCounter = 0;

export type SettingsState = ReturnType<typeof createSettingsState>;

/** The settings of the server, and the changes of the user that are not saved. */
export function createSettingsState(conn: () => Connection) {
  const [settings, setSettings] = createSignal<ZeppelinInterpreterSetting[]>([]);
  const [draftSettings, setDraftSettings] = createSignal<ZeppelinInterpreterSetting[]>([]);
  const [repos, setRepos] = createSignal<ZeppelinRepository[]>([]);
  const [draftRepos, setDraftRepos] = createSignal<ZeppelinRepository[]>([]);
  const [groups, setGroups] = createSignal<Record<string, ZeppelinInterpreterSetting>>({});
  const [version, setVersion] = createSignal("");
  const [usesOldForm, setUsesOldForm] = createSignal(false);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [selectedRepoId, setSelectedRepoId] = createSignal<string | null>(null);
  const [isSaving, setIsSaving] = createSignal(false);
  const [applyErrors, setApplyErrors] = createSignal<ApplyError[]>([]);
  const [isLoaded, setIsLoaded] = createSignal(false);
  const [isLoading, setIsLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");

  function api<T>(method: string, extra: Record<string, unknown> = {}): Promise<T> {
    return callSidecar<T>(method, { url: conn().url, ...connExtras(conn()), ...extra }, conn().id);
  }

  async function load() {
    setIsLoading(true);
    setLoadError("");
    try {
      const [serverSettings, loadedGroups, loadedRepos, server] = await Promise.all([
        api<ServerSetting[]>("zeppelin.interpreters"),
        api<Record<string, ZeppelinInterpreterSetting>>("zeppelin.interpreter.groups"),
        api<ServerRepository[]>("zeppelin.repository.list").then((list) => list.map(repositoryOfServer)),
        api<{ version: string }>("zeppelin.version"),
      ]);
      const loadedSettings = serverSettings.map(settingOfServer);
      setUsesOldForm(serverSettings.some(isOldForm));
      setSettings(loadedSettings);
      setDraftSettings(loadedSettings);
      setGroups(loadedGroups);
      setRepos(loadedRepos);
      setDraftRepos(loadedRepos);
      setVersion(server.version ?? "");
      if (!current()) setSelectedId(loadedSettings[0]?.id ?? null);
      if (!currentRepo()) setSelectedRepoId(loadedRepos[0]?.id ?? null);
      setIsLoaded(true);
    } catch (e) {
      setLoadError(String(e));
    } finally {
      setIsLoading(false);
    }
  }

  const current = () => draftSettings().find((s) => s.id === selectedId()) ?? null;
  const currentRepo = () => draftRepos().find((r) => r.id === selectedRepoId()) ?? null;

  function patchSetting(patch: Partial<ZeppelinInterpreterSetting>) {
    setDraftSettings((all) => all.map((s) => (s.id === selectedId() ? { ...s, ...patch } : s)));
  }

  function patchRepo(patch: Partial<ZeppelinRepository>) {
    setDraftRepos((all) => all.map((r) => (r.id === selectedRepoId() ? { ...r, ...patch } : r)));
  }

  function addSetting(name: string, groupName: string) {
    const group = groups()[groupName];
    const properties: Record<string, ZeppelinInterpreterProperty> = {};
    for (const [key, p] of Object.entries(group.properties ?? {})) {
      properties[key] = { name: p.name ?? key, value: p.value ?? p.defaultValue ?? "", type: p.type ?? "string", description: p.description ?? "" };
    }
    const setting: ZeppelinInterpreterSetting = {
      id: `draft:${draftCounter++}`,
      name,
      // Zeppelin 0.7 gives no group, and its id is random.
      group: group.group ?? groupName,
      properties,
      dependencies: group.dependencies ?? [],
      option: group.option ?? { perNote: "shared", perUser: "shared" },
      interpreterGroup: group.interpreterGroup ?? [],
    };
    setDraftSettings((all) => [...all, setting]);
    setSelectedId(setting.id);
  }

  function removeSetting(id: string) {
    setDraftSettings((all) => all.filter((s) => s.id !== id));
    setSelectedId(draftSettings()[0]?.id ?? null);
  }

  function addRepo(id: string) {
    setDraftRepos((all) => [...all, { id, url: "" }]);
    setSelectedRepoId(id);
  }

  function removeRepo(id: string) {
    setDraftRepos((all) => all.filter((r) => r.id !== id));
    setSelectedRepoId(draftRepos()[0]?.id ?? null);
  }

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

  const settingRequest = (setting: ZeppelinInterpreterSetting) => (usesOldForm() ? oldSettingRequest(setting) : setting);

  // The draft gets the id of the server. If the id stays unknown, the draft id marks the setting as created.
  async function createSetting(draft: ZeppelinInterpreterSetting) {
    const created = await api<{ id?: string } | null>("zeppelin.interpreter.setting.create", { setting: settingRequest(draft) });
    const id = created?.id ?? await findCreatedId(draft.name) ?? draft.id;
    batch(() => {
      setDraftSettings((all) => all.map((s) => (s.id === draft.id ? { ...s, id } : s)));
      if (selectedId() === draft.id) setSelectedId(id);
      recordSuccess({ kind: "setting.create", setting: { ...draft, id } });
    });
  }

  async function applyOp(op: PlanOp): Promise<void> {
    switch (op.kind) {
      case "setting.delete": await api("zeppelin.interpreter.setting.delete", { settingId: op.id }); break;
      case "setting.update": await api("zeppelin.interpreter.setting.update", { settingId: op.id, setting: settingRequest(op.setting) }); break;
      case "setting.create": await createSetting(op.setting); return;
      case "repo.delete": await api("zeppelin.repository.delete", { repositoryId: op.id }); break;
      case "repo.add": await api("zeppelin.repository.add", { repository: repositoryRequest(op.repository) }); break;
    }
    recordSuccess(op);
  }

  const changes = () => planChanges(
    { settings: settings(), repositories: repos() },
    { settings: draftSettings(), repositories: draftRepos() },
  );

  /** The result is false when a change has a fault. */
  function check(ops: PlanOp[]): boolean {
    const faults = ops.flatMap((op) => opFaults(op).map((message) => ({ op: describe(op), message })));
    setApplyErrors(faults);
    return faults.length === 0;
  }

  /** The result is false when the server refused a change. */
  async function save(ops: PlanOp[]): Promise<boolean> {
    setIsSaving(true);
    const errors: ApplyError[] = [];
    for (const op of ops) {
      try {
        await applyOp(op);
      } catch (e) {
        errors.push({ op: describe(op), message: String(e) });
      }
    }
    setIsSaving(false);
    setApplyErrors(errors);
    return errors.length === 0;
  }

  return {
    api, load, isLoaded, isLoading, loadError, version, groups,
    settings, draftSettings, current, selectedId, select: setSelectedId, patchSetting, addSetting, removeSetting,
    isUnsaved: () => isNewId(current()?.id ?? ""),
    draftRepos, currentRepo, selectedRepoId, selectRepo: setSelectedRepoId, patchRepo, addRepo, removeRepo,
    changes, check, save, isSaving, applyErrors,
  };
}
