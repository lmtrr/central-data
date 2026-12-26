// @vitest-environment jsdom
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it } from "vitest";
import DetailGrid, { type Detail } from "./DetailGrid";

afterEach(cleanup);

const valueOf = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling!;

it("shows each label with its value, and gives the full width only to a long value", () => {
  const url = "http://resource-manager.example.com:8088/proxy/application_1766_0001/";
  render(() => <DetailGrid rows={[["User", "etl"], ["Tracking URL", url, { wide: true }], ["Reason", "Running step", { wide: true }]]} />);
  expect(valueOf("User").textContent).toBe("etl");
  expect(valueOf("Tracking URL").getAttribute("title")).toBe(url);
  expect(valueOf("Tracking URL").parentElement!.classList).toContain("wide");
  expect(valueOf("Reason").parentElement!.classList).not.toContain("wide");
});

it("shows a status with the icon and the label of the tables", () => {
  render(() => <DetailGrid rows={[["State", "TERMINATED_WITH_ERRORS", { status: true }], ["Cluster", "WAITING", { status: true, tone: "success" }]]} />);
  expect(valueOf("State").textContent).toBe("Terminated with errors");
  expect(valueOf("State").querySelector(".status-icon.error")).not.toBeNull();
  expect(valueOf("Cluster").querySelector(".status-icon.success")).not.toBeNull();
});

it("mutes a missing value, also of a status or a wide item", () => {
  render(() => <DetailGrid rows={[["State", "—", { status: true }], ["Diagnostics", "—", { wide: true }]]} />);
  expect(document.querySelectorAll("dd.no-value")).toHaveLength(2);
  expect(document.querySelector(".status-icon, .wide")).toBeNull();
});

it("keeps the node of an unchanged row and updates a changed value", () => {
  const [rows, setRows] = createSignal<Detail[]>([["User", "etl"], ["State", "RUNNING", { status: true }]]);
  render(() => <DetailGrid rows={rows()} />);
  const user = valueOf("User");
  const text = user.firstChild;
  const change = (...state: Detail) => setRows([["User", "etl"], state]);

  change("State", "FAILED", { status: true });
  expect(valueOf("State").textContent).toBe("Failed");
  expect(valueOf("State").querySelector(".status-icon.error")).not.toBeNull();
  change("State", "—", { status: true });
  expect(valueOf("State").className).toBe("no-value");
  change("State", "as text");
  expect(valueOf("State").outerHTML).toBe('<dd title="as text">as text</dd>');
  change("State", "RUNNING", { status: true });
  expect(valueOf("State").querySelector(".status-icon.running")).not.toBeNull();

  expect(valueOf("User")).toBe(user);
  expect(user.firstChild).toBe(text);
});

it("takes the focus, so that the arrow keys can scroll a long list", () => {
  render(() => <DetailGrid rows={[["User", "etl"]]} />);
  expect(document.querySelector<HTMLElement>(".detail-grid")!.tabIndex).toBe(0);
});
