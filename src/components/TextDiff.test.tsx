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
