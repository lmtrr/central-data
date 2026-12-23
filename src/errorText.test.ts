import { expect, it } from "vitest";
import { errorText } from "./errorText";

it.each([
  [new Error("Cannot parse the URL"), "Cannot parse the URL"],
  [new TypeError(""), "TypeError"],
  ["HTTP 403", "HTTP 403"],
])("gives the text of %o without the name of the error class", (reason, text) => {
  expect(errorText(reason)).toBe(text);
});
