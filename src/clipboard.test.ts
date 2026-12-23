import { expect, it, vi } from "vitest";
import { copyOrReport } from "./clipboard";
import { messages } from "./status";

const copyText = vi.hoisted(() => vi.fn());
vi.mock("./contextmenu", () => ({ copyText }));

it("reports a refusal of the clipboard", async () => {
  copyText.mockRejectedValue(new Error("Clipboard is not available"));
  copyOrReport("abc");
  await vi.waitFor(() => expect(messages().map((m) => m.text)).toContain("Error: Clipboard is not available"));
  expect(copyText).toHaveBeenCalledWith("abc");
});
