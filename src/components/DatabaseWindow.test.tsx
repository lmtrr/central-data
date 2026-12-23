// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { setSetting, setState } from "../store";
import { shareSnapshot, snapshots, sparkWorkspace } from "../zeppelin/workspace";
import DatabaseWindow from "./DatabaseWindow";

afterEach(() => { cleanup(); localStorage.clear(); setState("connections", []); });

it("browses closed notes and shares only the selected snapshot on this connection", () => {
  setState("connections", [{ id: "a", name: "Local", type: "zeppelin", authType: "none" }]);
  createRoot(dispose => {
    sparkWorkspace("note:a:source", () => [{ id: "x", status: "FINISHED", text: "%spark.sql DESCRIBE db.sales",
      results: { msg: [{ type: "TABLE", data: "col_name\tdata_type\namount\tint" }] } }], () => null).save();
    dispose();
  });
  const { getByText, getByLabelText, queryByText } = render(() => <DatabaseWindow />);
  const open = (id: string) => sparkWorkspace(`note:${id}:target`, () => [], () => null);
  const { local, other, dispose } = createRoot(dispose => ({ local: open("a"), other: open("b"), dispose }));
  try {
    expect(getByText("amount")).toBeTruthy();
    fireEvent.input(getByLabelText("Find saved schemas"), { target: { value: "missing" } });
    expect(queryByText("amount")).toBeNull();
    expect(local.shared()).toEqual([]);
    fireEvent.click(getByLabelText("Share for completion"));
    expect(local.shared()[0].path).toBe("db.sales");
    expect(other.shared()).toEqual([]);
    expect(local.tables()).toEqual([]);
    fireEvent.click(getByLabelText("Share for completion"));
    expect(local.shared()).toEqual([]);
  } finally { dispose(); }
});

it("keeps the sharing when the user saves the metadata of the note again", () => {
  createRoot(dispose => {
    const source = sparkWorkspace("note:a:source", () => [], () => null);
    source.save();
    shareSnapshot("a", "source", true);
    source.save();
    expect(snapshots("a")[0].shared).toBe(true);
    dispose();
  });
});

it("shows the time of a snapshot in the time zone of the settings", () => {
  setSetting("timeZone", "utc");
  setState("connections", [{ id: "a", name: "Local", type: "zeppelin", authType: "none" }]);
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 2, 3, 4, 5) });
  try {
    createRoot(dispose => {
      sparkWorkspace("note:a:source", () => [], () => null).save();
      dispose();
    });
    const { getByText } = render(() => <DatabaseWindow />);
    expect(getByText("Note source · 2026-01-02 03:04:05")).toBeTruthy();
  } finally {
    vi.useRealTimers();
    setSetting("timeZone", "local");
  }
});
