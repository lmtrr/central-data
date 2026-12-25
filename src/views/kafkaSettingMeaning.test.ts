import { expect, it } from "vitest";
import { settingMeaning } from "./kafkaSettingMeaning";

it("tells a time and a size in units that a person reads", () => {
  expect(settingMeaning("retention.ms", "604800000")).toBe("7 d");
  expect(settingMeaning("max.message.bytes", " 2097152 ")).toBe("2.0 MiB");
});

it("tells the values that turn a limit off", () => {
  expect(settingMeaning("retention.ms", "-1")).toBe("No limit");
  expect(settingMeaning("retention.bytes", "-1")).toBe("No limit");
  expect(settingMeaning("flush.ms", "9223372036854775807")).toBe("No limit");
});

it("has no text for other settings and for values that are not numbers", () => {
  const cases: [string, string | null][] = [["cleanup.policy", "compact"], ["min.insync.replicas", "2"],
    ["retention.ms", ""], ["retention.ms", null], ["retention.ms", "7d"], ["local.retention.ms", "-2"]];
  expect(cases.map(([name, value]) => settingMeaning(name, value))).toEqual(cases.map(() => null));
});
