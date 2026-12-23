// @vitest-environment jsdom
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it } from "vitest";
import SummaryStrip, { type Metric } from "./SummaryStrip";

afterEach(cleanup);

it("shows a meter with the used part and the total", () => {
  render(() => <SummaryStrip metrics={[{ label: "Cores", value: "3 / 8", used: 3, total: 8 }]} />);
  const meter = screen.getByRole("meter", { name: "Cores" });
  expect(["now", "min", "max"].map((name) => meter.getAttribute(`aria-value${name}`))).toEqual(["3", "0", "8"]);
  expect(meter.querySelector<HTMLElement>(".fill")!.style.width).toBe("37.5%");
});

it.each([
  [79, "fill"], [80, "fill warning"], [94, "fill warning"], [95, "fill error"], [120, "fill error"],
])("colors the meter at %i percent as %s", (used, className) => {
  render(() => <SummaryStrip metrics={[{ label: "Memory", value: "", used, total: 100 }]} />);
  expect(screen.getByRole("meter").firstElementChild!.className.trim()).toBe(className);
});

it("shows no meter when the total is zero or not known", () => {
  render(() => <SummaryStrip metrics={[
    { label: "Cores", value: "0 / 0", used: 0, total: 0 },
    { label: "Memory", value: "—", used: 1, total: null },
    { label: "Nodes", value: "2 / 3" },
  ]} />);
  expect(screen.queryByRole("meter")).toBeNull();
});

it("shows the icon of the tone before the value", () => {
  render(() => <SummaryStrip metrics={[{ label: "Dead", value: "2", tone: "error" }]} />);
  expect(screen.getByText("2").querySelector(".status-icon.error")).not.toBeNull();
});

it("keeps the meter after a data change, so that its transition runs", () => {
  const [metrics, setMetrics] = createSignal<Metric[]>([{ label: "Cores", value: "3 / 8", used: 3, total: 8 }]);
  render(() => <SummaryStrip metrics={metrics()} />);
  const fill = screen.getByRole("meter").firstElementChild as HTMLElement;
  setMetrics([{ label: "Cores", value: "8 / 8", used: 8, total: 8, tone: "error" }]);
  expect(screen.getByRole("meter").firstElementChild).toBe(fill);
  expect(fill.style.width).toBe("100%");
  expect(screen.getByText("8 / 8").querySelector(".status-icon.error")).not.toBeNull();
});
