// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import TextDiff from "./TextDiff";

afterEach(cleanup);

it("marks each changed line, not only the first line of a change", () => {
  const { container } = render(() => <TextDiff before={"same\na\nb"} after={"same\nc\nd\n"} />);
  const lines = (tag: string) => [...container.querySelectorAll(tag)].map(line => line.textContent);
  expect(lines("del")).toEqual(["- a", "- b"]);
  expect(lines("ins")).toEqual(["+ c", "+ d"]);
  expect(lines("span")).toEqual(["  same"]);
});

it("does not mark a line that differs only in its line ending", () => {
  const { container } = render(() => <TextDiff before={"a\r\nb\r\n"} after={"a\nc\n"} />);
  expect([...container.querySelectorAll("del, ins")].map(line => line.textContent)).toEqual(["- b", "+ c"]);
});

it("shows both texts when the comparison takes too long", () => {
  const text = (name: string) => Array.from({ length: 6000 }, (_, i) => `${name} ${i}`).join("\n");
  const { container } = render(() => <TextDiff before={text("old")} after={text("new")} />);
  expect(container.textContent).toContain("The comparison took too long");
  expect([container.querySelectorAll("del").length, container.querySelectorAll("ins").length]).toEqual([6000, 6000]);
});
