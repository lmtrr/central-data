// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { setSetting } from "../store";
import { cachedQuery, queryClient } from "../views/spark/query";
import { useMonitorActions } from "./MonitorActions";

afterEach(() => { cleanup(); queryClient.clear(); });

it("lets a request finish when the server is slower than the automatic refresh", async () => {
  setSetting("autorefresh:slow", 0.02);
  let answers = 0;
  const read = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return ++answers;
  });
  render(() => {
    useMonitorActions("t", () => "slow");
    const query = cachedQuery(() => ["slow", "jobs"], read);
    return <p>{query.data()}</p>;
  });
  await waitFor(() => expect(Number(document.querySelector("p")!.textContent)).toBeGreaterThanOrEqual(3));
  expect(read.mock.calls.length).toBeLessThanOrEqual(answers + 1);
});
