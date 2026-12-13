// @vitest-environment jsdom
import { fireEvent, render } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { NoteIndex } from "./ZeppelinNotesView";
import { invalidateIndex } from "../../zeppelin/indexEvents";

const notes = [{ id: "a", name: "Sales" }, { id: "b", name: "Totals" }];

it("reads unopened notes only on request and can clear the index", async () => {
  const read = vi.fn().mockResolvedValueOnce({ paragraphs: [{ text: "def calculate():" }] }).mockRejectedValueOnce(Error());
  const open = vi.fn();
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={open} />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(app.getByText("Index 2 notes"));
  fireEvent.click(await app.findByText("calculate | Sales | Cell 1"));
  expect(open).toHaveBeenCalledWith(notes[0]);
  fireEvent.click(app.getByText("Clear index"));
  expect(app.queryByText(/calculate/)).toBeNull();
  app.unmount();
});

it("stops before reading another note and discards a late response", async () => {
  const read = vi.fn().mockResolvedValue({ paragraphs: [{ text: "x = 1" }] });
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={vi.fn()} />);
  fireEvent.click(app.getByText("Index 2 notes"));
  fireEvent.click(app.getByText("Stop indexing"));
  await Promise.resolve();
  expect(read).toHaveBeenCalledOnce();
  expect(app.queryByText(/Cell 1/)).toBeNull();
  app.unmount();
});

it("invalidates saved declarations only for the edited connection", async () => {
  const read = vi.fn().mockResolvedValue({ paragraphs: [{ text: "x = 1" }] });
  const app = render(() => <NoteIndex connection="a" notes={notes} read={read} open={vi.fn()} />);
  await fireEvent.click(app.getByText("Index 2 notes"));
  await app.findByText(/x \| Sales/);
  invalidateIndex("other");
  expect(app.getByText(/x \| Sales/)).toBeTruthy();
  invalidateIndex("a");
  expect(app.queryByText(/x \| Sales/)).toBeNull();
  app.unmount();
});
