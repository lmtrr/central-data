import { describe, expect, it } from "vitest";
import { bindingRows, planChanges, type SettingsDraft } from "./settings";
import type { ZeppelinInterpreterSetting, ZeppelinRepository } from "./types";

const setting = (id: string, name = id, group = id, extra = {}): ZeppelinInterpreterSetting => ({
  id, name, group,
  interpreterGroup: [{ name: id }, { name: `${id}.sql` }],
  properties: { k: { name: "k", value: "v" } },
  dependencies: [],
  option: { perNote: "shared", perUser: "shared" },
  ...extra,
});

describe("bindingRows", () => {
  it("puts the default group first, then alphabetical, with % tags", () => {
    const rows = bindingRows(
      [setting("zzz"), setting("spark"), setting("abc")], "spark");
    expect(rows[0].id).toBe("spark");
    expect(rows[0].isDefault).toBe(true);
    expect(rows[0].interpreters).toEqual(["%spark", "%spark.sql"]);
    expect(rows.slice(1).map((r) => r.id)).toEqual(["abc", "zzz"]);
  });
});

describe("planChanges", () => {
  const repo = (id: string, url = "https://x/"): ZeppelinRepository => ({ id, url });
  const base: SettingsDraft = {
    settings: [setting("a"), setting("b")],
    repositories: [repo("r1"), repo("r2")],
  };

  it("no changes -> empty plan", () => {
    expect(planChanges(base, base)).toEqual([]);
  });

  it("new draft id -> create; missing -> delete; changed -> update, in order", () => {
    const draft: SettingsDraft = {
      settings: [
        { ...setting("a"), properties: { k: { name: "k", value: "v2" } } },
        { ...setting("draft:new-1"), name: "new", group: "md" },
      ],
      repositories: base.repositories,
    };
    const ops = planChanges(base, draft);
    expect(ops.map((o) => o.kind)).toEqual([
      "setting.delete", "setting.update", "setting.create",
    ]);
    expect((ops[0] as { id: string }).id).toBe("b");
    expect((ops[1] as { id: string }).id).toBe("a");
  });

  it("a changed repo is delete + add in that order", () => {
    const draft: SettingsDraft = {
      settings: base.settings,
      repositories: [repo("r1", "https://y/"), repo("r2")],
    };
    const ops = planChanges(base, draft);
    expect(ops).toEqual([
      { kind: "repo.delete", id: "r1" },
      { kind: "repo.add", repository: { id: "r1", url: "https://y/" } },
    ]);
  });

  it("added and removed repos", () => {
    const draft: SettingsDraft = {
      settings: base.settings,
      repositories: [repo("r2"), repo("r3")],
    };
    const ops = planChanges(base, draft);
    expect(ops).toEqual([
      { kind: "repo.delete", id: "r1" },
      { kind: "repo.add", repository: { id: "r3", url: "https://x/" } },
    ]);
  });
});
