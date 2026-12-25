import { expect, it, vi } from "vitest";
import { callSidecar } from "../sidecar";
import { testConnection } from "./test";
import type { Connection } from "./types";

vi.mock("../sidecar", () => ({ callSidecar: vi.fn() }));

const textFor = async (conn: Partial<Connection>) => (await testConnection({ id: "c", name: "c", ...conn } as Connection)).text;

it("uses the singular for a server with one item", async () => {
  vi.mocked(callSidecar).mockResolvedValue(["one"]);
  expect(await textFor({ type: "hive" })).toBe("Connected. 1 database");
  expect(await textFor({ type: "kafka" })).toBe("Connected. 1 topic");
  expect(await textFor({ type: "kafka", kafka: { schemaRegistryUrl: "http://registry" } as Connection["kafka"] }))
    .toBe("Connected. 1 topic, 1 schema subject");
});
