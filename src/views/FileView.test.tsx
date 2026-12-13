// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import FileView from "./FileView";

const preview = vi.hoisted(() => vi.fn());
vi.mock("../sidecar", () => ({ callSidecar: preview }));

it("reads a page from disk and hides its lookahead row", async () => {
  const schema = [{ name: "id" }];
  preview.mockResolvedValueOnce({ schema, rows: Array.from({ length: 201 }, (_, i) => [i]) })
    .mockResolvedValueOnce({ schema, rows: [[200]] });
  const app = render(() => <FileView filePath="result.csv" tabKey="file" />);
  await waitFor(() => expect(app.getByText("200 rows")).toBeTruthy());
  expect(app.queryByText("200")).toBeNull();
  fireEvent.click(app.getByText("Next"));
  await waitFor(() => expect(app.getByText("Page 2")).toBeTruthy());
  expect(preview).toHaveBeenLastCalledWith("file.preview", { path: "result.csv", offset: 200, limit: 201 });
  expect(app.getByText("200")).toBeTruthy();
  expect(app.getByText("Next").hasAttribute("disabled")).toBe(true);
  app.unmount();
});
