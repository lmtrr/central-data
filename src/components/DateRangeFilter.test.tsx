// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { setSetting } from "../store";
import DateRangeFilter from "./DateRangeFilter";

const KEY = "started:test";

beforeEach(() => { setSetting(KEY, { preset: "any", from: null, to: null }); });
afterEach(cleanup);

function openFilter() {
  const onChange = vi.fn();
  const ui = render(() => <DateRangeFilter label="Started" settingKey={KEY} onChange={onChange} />);
  const toggle = ui.getByRole("button", { name: /^Started/ });
  fireEvent.click(toggle);
  return { ...ui, toggle, onChange };
}

it("gives the focus back to the filter button after a preset", () => {
  const { getByRole, queryByRole, toggle, onChange } = openFilter();
  fireEvent.click(getByRole("button", { name: "Last hour" }));
  expect(onChange).toHaveBeenCalledOnce();
  expect(queryByRole("button", { name: "Custom range" })).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

it.each([
  ["Escape", (toggle: HTMLElement) => fireEvent.keyDown(toggle, { key: "Escape" })],
  ["a click outside", () => fireEvent.mouseDown(document.body)],
])("closes on %s", (_name, close) => {
  const { queryByRole, toggle, onChange } = openFilter();
  close(toggle);
  expect(queryByRole("button", { name: "Custom range" })).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it("tells when the custom start is after the end and keeps the old range", () => {
  const { getByRole, getByLabelText, onChange } = openFilter();
  fireEvent.click(getByRole("button", { name: "Custom range" }));
  fireEvent.input(getByLabelText("From"), { target: { value: "2026-12-02T10:00" } });
  const calls = onChange.mock.calls.length;
  fireEvent.input(getByLabelText("To"), { target: { value: "2026-12-01T10:00" } });
  expect(getByRole("alert").textContent).toBe("The start is after the end.");
  expect(onChange).toHaveBeenCalledTimes(calls);
});

it("reads and shows a custom range in UTC when the settings show UTC", () => {
  const systemZone = process.env.TZ;
  process.env.TZ = "Asia/Ho_Chi_Minh";
  setSetting("timeZone", "utc");
  onTestFinished(() => {
    if (systemZone === undefined) delete process.env.TZ;
    else process.env.TZ = systemZone;
    setSetting("timeZone", "local");
  });
  const { getByRole, getByLabelText, toggle, onChange } = openFilter();
  fireEvent.click(getByRole("button", { name: "Custom range" }));
  fireEvent.input(getByLabelText("From"), { target: { value: "2026-12-01T20:00" } });
  expect(onChange).toHaveBeenLastCalledWith({ preset: "custom", from: Date.UTC(2026, 11, 1, 20), to: null });
  expect((getByLabelText("From") as HTMLInputElement).value).toBe("2026-12-01T20:00");
  expect(toggle.textContent).toContain("2026-12-01 –");
});
