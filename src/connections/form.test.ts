import { expect, it } from "vitest";
import { connectionFrom, formErrors, formFrom } from "./form";
import type { Connection } from "./types";

const flink: Connection = { id: "f", name: "Flink", type: "flink", url: "http://flink:8081", authType: "none", enabled: true };

it("does not save a wrong port that is in the hidden field of the proxy", () => {
  const saved = formFrom(flink);
  const form = { ...saved, proxyMode: "system" as const, proxyPort: "80a" };
  expect(formErrors(flink, form)).toEqual({});
  expect(connectionFrom(flink, form, saved).proxy).toEqual({ mode: "system" });
});

it("gives the same connection for a form without changes", () => {
  const saved = formFrom(flink);
  expect(connectionFrom(flink, saved, saved)).toEqual({ ...flink, timeoutSec: 15 });
});
