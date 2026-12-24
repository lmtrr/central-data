import { describe, expect, it } from "vitest";
import { groupsFromSettings } from "./interpreters";
import { applyToBaseline, bindingRows, planChanges, type SettingsDraft } from "./settings";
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
      groupsFromSettings([setting("zzz"), setting("spark"), setting("abc")]), "spark");
    expect(rows[0].id).toBe("spark");
    expect(rows[0].isDefault).toBe(true);
    expect(rows[0].interpreters).toEqual(["%spark", "%spark.sql"]);
    expect(rows.slice(1).map((r) => r.id)).toEqual(["abc", "zzz"]);
  });

  it("finds the default by the name of the setting, as Zeppelin does", () => {
    const rows = bindingRows(groupsFromSettings([setting("2ABC", "spark"), setting("2DEF", "spark-prod")]), "spark-prod");
    expect(rows.filter((r) => r.isDefault).map((r) => r.name)).toEqual(["spark-prod"]);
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

describe("applyToBaseline", () => {
  const original: ZeppelinRepository = { id: "r1", url: "https://x/" };
  const changed: ZeppelinRepository = { id: "r1", url: "https://y/" };
  const base: SettingsDraft = { settings: [setting("a"), setting("b")], repositories: [original] };

  it("leaves nothing to do after each operation of a plan is applied", () => {
    const draft: SettingsDraft = {
      settings: [setting("a", "renamed"), setting("draft:0", "new")],
      repositories: [changed, { id: "r2" }],
    };
    const ops = planChanges(base, draft);
    expect(ops.map((o) => o.kind)).toEqual([
      "setting.delete", "setting.update", "setting.create", "repo.delete", "repo.add", "repo.add",
    ]);
    expect(planChanges(ops.reduce(applyToBaseline, base), draft)).toEqual([]);
  });

  it("keeps an operation that failed in the next plan", () => {
    const draft: SettingsDraft = { ...base, settings: [setting("a", "renamed"), setting("b"), setting("draft:0", "new")] };
    const [update, create] = planChanges(base, draft);
    expect(planChanges(applyToBaseline(base, create), draft)).toEqual([update]);
  });

  it("adds a changed repository again when only its delete was successful", () => {
    const draft: SettingsDraft = { ...base, repositories: [changed] };
    const deleted = applyToBaseline(base, { kind: "repo.delete", id: "r1" });
    expect(planChanges(deleted, draft)).toEqual([{ kind: "repo.add", repository: changed }]);
    const restored = applyToBaseline(deleted, { kind: "repo.add", repository: original });
    expect(planChanges(restored, draft)).toEqual(planChanges(base, draft));
  });

  it("replaces a repository when only its add was successful", () => {
    const added = applyToBaseline(base, { kind: "repo.add", repository: changed });
    expect(added.repositories).toEqual([changed]);
  });
});
