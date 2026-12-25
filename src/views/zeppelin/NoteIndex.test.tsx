// @vitest-environment jsdom
import { fireEvent, render } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { NoteIndex } from "./ZeppelinNotesView";
import { invalidateIndex } from "../../zeppelin/indexEvents";

const notes = [{ id: "a", name: "Sales" }, { id: "b", name: "Totals" }];

it("lets the user search completed notes before the last read returns", async () => {
  const pending = Promise.withResolvers<string[]>();
  const read = vi.fn().mockResolvedValueOnce(["def subtotal():"]).mockReturnValueOnce(pending.promise);
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={vi.fn()} />);
  fireEvent.click(app.getByText("Index 2 notes"));
  await app.findByText(/Reading 2 of 2/);
  expect(app.getByText("subtotal")).toBeTruthy();
  fireEvent.input(app.getByLabelText("Search indexed declarations"), { target: { value: "final" } });
  pending.resolve(["final_total = 2"]);
  await app.findByText("final_total");
  expect(app.queryByText("subtotal")).toBeNull();
  app.unmount();
});

it("reads unopened notes only on request and can clear the index", async () => {
  const read = vi.fn().mockResolvedValueOnce(["def calculate():"]).mockRejectedValueOnce(Error());
  const open = vi.fn();
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={open} />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(app.getByText("Index 2 notes"));
  const hit = (await app.findByText("calculate")).closest("button")!;
  expect([...hit.children].map(part => part.textContent)).toEqual(["calculate", "Sales", "Cell 1"]);
  fireEvent.click(hit);
  expect(open).toHaveBeenCalledWith(notes[0], 1);
  fireEvent.click(app.getByText("Clear index"));
  expect(app.queryByText(/calculate/)).toBeNull();
  app.unmount();
});

it("retries only unavailable notes and keeps successful declarations", async () => {
  const read = vi.fn().mockResolvedValueOnce(["x = 1"]).mockRejectedValueOnce(Error()).mockResolvedValueOnce(["y = 2"]);
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={vi.fn()} />);
  fireEvent.click(app.getByText("Index 2 notes"));
  fireEvent.click(await app.findByText("Retry unavailable notes"));
  await app.findByText("y");
  expect(app.getByText("x")).toBeTruthy();
  expect(read.mock.calls.flat()).toEqual(["a", "b", "b"]);
  app.unmount();
});

it("filters declarations by notebook path without a second read", async () => {
  const read = vi.fn().mockResolvedValue(["x = 1"]);
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={vi.fn()} />);
  fireEvent.click(app.getByText("Index 2 notes"));
  fireEvent.input(await app.findByLabelText("Search indexed declarations"), { target: { value: "sales" } });
  expect(app.getByText("x")).toBeTruthy();
  expect(app.queryByText(/Totals/)).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
  app.unmount();
});

it("stops before reading another note and discards a late response", async () => {
  const read = vi.fn().mockResolvedValue(["x = 1"]);
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={vi.fn()} />);
  fireEvent.click(app.getByText("Index 2 notes"));
  fireEvent.click(app.getByText("Stop indexing"));
  await Promise.resolve();
  expect(read).toHaveBeenCalledOnce();
  expect(app.queryByText(/Cell 1/)).toBeNull();
  app.unmount();
});

it("invalidates saved declarations only for the edited connection", async () => {
  const read = vi.fn().mockResolvedValue(["x = 1"]);
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={vi.fn()} />);
  await fireEvent.click(app.getByText("Index 2 notes"));
  await app.findByText("Sales");
  invalidateIndex("other");
  expect(app.getByText("Sales")).toBeTruthy();
  invalidateIndex("a");
  expect(app.queryByText("Sales")).toBeNull();
  app.unmount();
});
