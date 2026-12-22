import { expect, it, vi } from "vitest";
import { hdfsBrowserUrl, openLink } from "./links";
import { messages } from "./status";

const openUrl = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));

it("reports a link that the system does not open", async () => {
  openUrl.mockRejectedValueOnce("Not allowed to open url");
  await openLink("http://spark");
  expect(messages().at(-1)).toMatchObject({ kind: "error", text: expect.stringContaining("Not allowed") });
});

it("adds a scheme to an address that has none", async () => {
  await openLink("rm-host:8088/proxy/application_1/");
  expect(openUrl).toHaveBeenLastCalledWith("http://rm-host:8088/proxy/application_1/");
});

it("encodes an HDFS path for the browser", () => {
  expect(hdfsBrowserUrl("http://nn:9870/", "/a b/50%#1")).toBe("http://nn:9870/explorer.html#/a%20b/50%25%231");
});
