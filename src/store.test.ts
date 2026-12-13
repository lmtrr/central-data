import { beforeEach, expect, it } from "vitest";
import { activateTab, closeTab, navBack, navForward, openTab, setState, state } from "./store";

beforeEach(() => setState({ tabs: [], activeTab: null, backStack: [], forwardStack: [] }));

it("goes back to the previous distinct tab after closing the active tab", () => {
  for (const key of ["a", "b", "c"]) openTab({ key, kind: "file", title: key });
  closeTab("c");
  expect(state.activeTab).toBe("b");
  navBack();
  expect(state.activeTab).toBe("a");
  navForward();
  expect(state.activeTab).toBe("b");
});

it("skips the replacement tab in forward history after closing a tab", () => {
  for (const key of ["a", "b", "c"]) openTab({ key, kind: "file", title: key });
  activateTab("a");
  navBack();
  navBack();
  closeTab("b");
  expect(state.activeTab).toBe("c");
  navForward();
  expect(state.activeTab).toBe("a");
});
