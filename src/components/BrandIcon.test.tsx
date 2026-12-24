// @vitest-environment jsdom
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it } from "vitest";
import BrandIcon from "./BrandIcon";

afterEach(cleanup);

it("adds no text to the name and no tooltip", () => {
  render(() => <button><BrandIcon type="s3" />lake</button>);
  const button = screen.getByRole("button", { name: "lake" });
  expect(button.querySelector("svg")).not.toBeNull();
  expect(button.querySelector("title")).toBeNull();
});
