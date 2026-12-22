// @vitest-environment jsdom
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, it } from "vitest";
import Tabs from "./Tabs";

it("selects and focuses the next tab with the arrow keys, and goes around at the end", () => {
  const [active, setActive] = createSignal<"Jobs" | "Stages">("Jobs");
  render(() => <Tabs tabs={["Jobs", "Stages"]} active={active()} onSelect={setActive} />);
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  screen.getByRole("tab", { name: "Jobs" }).focus();
  press("ArrowRight");
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Stages", selected: true }));
  press("ArrowRight");
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Jobs", selected: true }));
});
