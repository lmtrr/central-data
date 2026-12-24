import { compareNames } from "../sortOrder";
import type { ZeppelinInterpreterSetting, ZeppelinRepository } from "./types";

export interface BindingRow {
  id: string;
  name: string;
  group: string;
  isDefault: boolean;
  interpreters: string[];
}

export function bindingRows(
  settings: ZeppelinInterpreterSetting[],
  defaultGroup: string | null,
): BindingRow[] {
  const rows = settings.map((s) => ({
    id: s.id,
    name: s.name,
    group: s.group,
    isDefault: s.name === defaultGroup,
    interpreters: (s.interpreterGroup ?? []).map((i) => `%${i.name}`),
  }));
  return rows.sort((a, b) =>
    Number(b.isDefault) - Number(a.isDefault) || compareNames(a.name, b.name));
}

export interface SettingsDraft {
  settings: ZeppelinInterpreterSetting[];
  repositories: ZeppelinRepository[];
}

export type PlanOp =
  | { kind: "setting.delete"; id: string }
  | { kind: "setting.update"; id: string; setting: ZeppelinInterpreterSetting }
  | { kind: "setting.create"; setting: ZeppelinInterpreterSetting }
  | { kind: "repo.delete"; id: string }
  | { kind: "repo.add"; repository: ZeppelinRepository };

function settingComparable(s: ZeppelinInterpreterSetting): string {
  return JSON.stringify({
    name: s.name, group: s.group,
    properties: s.properties ?? {},
    dependencies: s.dependencies ?? [],
    option: s.option ?? {},
  });
}

function repoComparable(r: ZeppelinRepository): string {
  return JSON.stringify({
    url: r.url ?? "", username: r.username ?? "", password: r.password ?? "",
    proxy: r.proxy ?? null,
  });
}

export const isNewId = (id: string) => id.startsWith("draft:");

export function planChanges(original: SettingsDraft, draft: SettingsDraft): PlanOp[] {
  const ops: PlanOp[] = [];
  const origSettings = new Map(original.settings.map((s) => [s.id, s]));
  const draftSettings = new Map(draft.settings.map((s) => [s.id, s]));

  for (const s of original.settings) {
    if (!draftSettings.has(s.id)) ops.push({ kind: "setting.delete", id: s.id });
  }
  for (const s of draft.settings) {
    const orig = origSettings.get(s.id);
    if (!orig) {
      if (isNewId(s.id)) ops.push({ kind: "setting.create", setting: s });
      continue;
    }
    if (settingComparable(orig) !== settingComparable(s)) {
      ops.push({ kind: "setting.update", id: s.id, setting: s });
    }
  }

  const origRepos = new Map(original.repositories.map((r) => [r.id, r]));
  const draftRepos = new Map(draft.repositories.map((r) => [r.id, r]));
  for (const r of original.repositories) {
    const d = draftRepos.get(r.id);
    if (!d) ops.push({ kind: "repo.delete", id: r.id });
    else if (repoComparable(r) !== repoComparable(d)) {
      ops.push({ kind: "repo.delete", id: r.id });
      ops.push({ kind: "repo.add", repository: d });
    }
  }
  for (const r of draft.repositories) {
    if (!origRepos.has(r.id)) ops.push({ kind: "repo.add", repository: r });
  }
  return ops;
}

// Gives the state of the server after an operation that was successful.
export function applyToBaseline(baseline: SettingsDraft, op: PlanOp): SettingsDraft {
  const { settings, repositories } = baseline;
  switch (op.kind) {
    case "setting.delete": return { settings: settings.filter((s) => s.id !== op.id), repositories };
    case "setting.update": return { settings: settings.map((s) => (s.id === op.id ? op.setting : s)), repositories };
    case "setting.create": return { settings: [...settings, op.setting], repositories };
    case "repo.delete": return { settings, repositories: repositories.filter((r) => r.id !== op.id) };
    case "repo.add":
      // The server replaces a repository that has the same id.
      return { settings, repositories: [...repositories.filter((r) => r.id !== op.repository.id), op.repository] };
  }
}
