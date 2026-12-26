// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { createSignal, Show } from "solid-js";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import ViewBoundary from "./ViewBoundary";

beforeEach(() => { cleanup(); });

describe("a view that fails", () => {
  it("shows the reason and a retry button in its place, and the retry draws the view again", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [broken, setBroken] = createSignal(true);
    const View = () => {
      if (broken()) throw new Error("cannot read the job list");
      return <div>the view</div>;
    };
    render(() => (
      <>
        <div>the sidebar</div>
        <ViewBoundary name="Local Spark"><Show when={true}><View /></Show></ViewBoundary>
      </>
    ));
    expect(screen.getByText("the sidebar")).toBeTruthy();
    expect(screen.getByText('"Local Spark" cannot be shown')).toBeTruthy();
    expect(screen.getByText(/cannot read the job list/)).toBeTruthy();
    setBroken(false);
    fireEvent.click(screen.getByText("Try again"));
    expect(screen.getByText("the view")).toBeTruthy();
  });
});
