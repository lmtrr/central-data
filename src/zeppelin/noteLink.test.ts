import { expect, it, vi } from "vitest";
import type { Connection } from "../connections/types";
import { noteCommands } from "./noteCommands";

const copyOrReport = vi.hoisted(() => vi.fn());
vi.mock("../clipboard", () => ({ copyOrReport }));

it("copies the link of a note without the login of the saved address", () => {
  const conn = { id: "z", name: "z", type: "zeppelin", url: "http://ann:secret@z:8080/" } as Connection;
  noteCommands(conn, { id: "2ABC", name: "daily" }).find((item) => item.label === "Copy Link")!.onClick!();
  expect(copyOrReport).toHaveBeenCalledWith("http://z:8080/#/notebook/2ABC");
});
