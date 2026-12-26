// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import ErrorBanner from "./ErrorBanner";

afterEach(cleanup);

it("tells a screen reader about the error and offers a new try", () => {
  const onRetry = vi.fn();
  render(() => <ErrorBanner error="No connection" onRetry={onRetry} />);
  expect(screen.getByRole("alert").textContent).toContain("No connection");
  fireEvent.click(screen.getByText("Retry"));
  expect(onRetry).toHaveBeenCalledOnce();
});
