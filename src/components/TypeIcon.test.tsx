// @vitest-environment jsdom
import { createSignal } from "solid-js";
import { render } from "@solidjs/testing-library";
import { expect, it } from "vitest";
import type { ConnectionType } from "../connections/types";
import { TypeIcon } from "./ToolWindow";

it("replaces the file icon when the connection type becomes known, and back", () => {
  const [type, setType] = createSignal<ConnectionType>();
  const { container } = render(() => <TypeIcon type={type()} />);
  const fileIcon = container.innerHTML;

  setType("kafka");
  expect(container.querySelector(".brand-icon")).not.toBeNull();

  setType(undefined);
  expect(container.innerHTML).toBe(fileIcon);
});
