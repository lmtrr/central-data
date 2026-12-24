// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it } from "vitest";
import { queryClient } from "../queryClient";
import RefreshButton from "./RefreshButton";

afterEach(() => {
  cleanup();
  queryClient.clear();
});

it("is busy only while its own connection loads data", async () => {
  render(() => <><RefreshButton connId="a" onClick={() => {}} /><RefreshButton connId="b" onClick={() => {}} /></>);
  const busy = () => screen.getAllByTitle("Refresh (⌘R)").map((button) => button.getAttribute("aria-busy"));
  expect(busy()).toEqual(["false", "false"]);
  let answer = (_value: string) => {};
  void queryClient.fetchQuery({ queryKey: ["a", "list"], queryFn: () => new Promise<string>((done) => { answer = done; }) });
  await waitFor(() => expect(busy()).toEqual(["true", "false"]));
  answer("done");
  await waitFor(() => expect(busy()).toEqual(["false", "false"]));
});
