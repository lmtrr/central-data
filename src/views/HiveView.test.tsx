// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { MenuItem } from "../components/PopupMenu";
import type { Connection } from "../connections/types";
import HiveView from "./HiveView";
import { requestRefresh } from "../refresh";
import { setState, state } from "../store";
import { requestTableSelection } from "../viewRequests";
import { queryClient } from "./spark/query";

const { call, copy, menus } = vi.hoisted(() => ({
  call: vi.fn(), copy: vi.fn(async (_text: string) => {}), menus: { items: [] as MenuItem[] },
}));
vi.mock("../sidecar", () => ({ callSidecar: call }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../contextmenu", () => ({ copyText: copy, openContextMenu: (_event: Event, items: MenuItem[]) => { menus.items = items; } }));

const conn = {
  id: "c", name: "c", type: "hive", url: "", authType: "none", hive: { uri: "thrift://localhost:9083" },
} as Connection;

const orders = {
  name: "orders", database: "sales", type: "MANAGED_TABLE", owner: "ann", createdAt: 1_700_000_000_000,
  location: "hdfs://nn/sales/orders", format: "Parquet", inputFormat: "in", outputFormat: "out", serde: "serde",
  columns: [{ name: "id", type: "bigint", comment: "order key" }],
  partitionKeys: [{ name: "day", type: "date", comment: null }],
  bucketColumns: [], bucketCount: null, sortColumns: [], skewedColumns: [], serdeParameters: [], parameters: [{ name: "numFiles", value: "7" }], viewText: null,
};
const odd = { ...orders, name: "odd`name", location: null, partitionKeys: [] };
const recent = { ...orders, name: "recent", type: "VIRTUAL_VIEW", partitionKeys: [], viewText: "SELECT id FROM orders" };
const details = [orders, odd, recent];
let partitions = { names: ["day=2", "day=1"], total: 2 };

beforeEach(() => {
  partitions = { names: ["day=2", "day=1"], total: 2 };
  call.mockImplementation(async (method: string, params: { database: string; table: string }) => {
    switch (method) {
      case "hive.databases": return ["sales", "staging"];
      case "hive.tables": return params.database === "sales" ? details.map((t) => t.name) : ["raw_events"];
      case "hive.table": return details.find((t) => t.name === params.table);
      case "hive.partitions": return partitions;
    }
  });
});
afterEach(() => { cleanup(); queryClient.clear(); call.mockReset(); copy.mockClear(); });

const methods = () => call.mock.calls.map(([method]) => method);
const click = async (text: string) => fireEvent.click(await screen.findByText(text));
const rowOf = (text: string) => screen.getByText(text).closest("tr")!;

async function openTable(name: string) {
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await click("sales");
  await click(name);
  await screen.findByText("Copy SELECT");
}

it("filters the databases and the tables, and shows the number of tables", async () => {
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await click("sales");
  await screen.findByText("orders");
  expect(screen.getByText(/tables in/).textContent).toBe("3 tables in sales");
  fireEvent.input(screen.getByLabelText("Filter tables"), { target: { value: "ord" } });
  await waitFor(() => expect(screen.queryByText("recent")).toBeNull());
  expect(screen.getByText("orders")).toBeTruthy();
  fireEvent.input(screen.getByLabelText("Filter databases"), { target: { value: "stag" } });
  await waitFor(() => expect(screen.queryByText("sales")).toBeNull());
  expect(screen.getByText("staging")).toBeTruthy();
});

it("shows the columns and marks the partition keys", async () => {
  await openTable("orders");
  expect(rowOf("id").textContent).toContain("bigint");
  expect(rowOf("id").textContent).toContain("order key");
  expect(rowOf("id").textContent).not.toContain("Partition key");
  expect(rowOf("day").textContent).toContain("Partition key");
});

it("reads the partitions only when their tab is open", async () => {
  await openTable("orders");
  expect(methods()).not.toContain("hive.partitions");
  await click("Partitions");
  await screen.findByText("day=2");
  expect(call).toHaveBeenLastCalledWith("hive.partitions",
    expect.objectContaining({ uri: "thrift://localhost:9083", database: "sales", table: "orders", limit: 10000 }), "c");
  expect(screen.queryByText(/of 2 partitions/)).toBeNull();
});

it("tells the user when the partition list is partial, and lets the server search all partitions", async () => {
  partitions = { names: ["day=2", "day=1"], total: 12000 };
  await openTable("orders");
  await click("Partitions");
  expect((await screen.findByText(new RegExp(`last 2 of ${(12000).toLocaleString()} partitions`)))).toBeTruthy();
  const search = (value: string) => fireEvent.input(screen.getByLabelText("Filter partitions"), { target: { value } });
  partitions = { names: ["day=0"], total: 1 };
  search("day=0");
  await screen.findByText(`1 of ${(12000).toLocaleString()} partitions has this text.`);
  expect(screen.getByText("day=0")).toBeTruthy();
  expect(call).toHaveBeenLastCalledWith("hive.partitions", expect.objectContaining({ filter: "day=0" }), "c");
  call.mockRejectedValue(new Error("metastore is busy"));
  search("day=2");
  await screen.findByText(new RegExp(`Could not search all ${(12000).toLocaleString()} partitions`), undefined, { timeout: 3000 });
  expect(screen.getByText("day=2")).toBeTruthy();
});

it("filters the partitions by name", async () => {
  await openTable("orders");
  await click("Partitions");
  await screen.findByText("day=1");
  fireEvent.input(screen.getByLabelText("Filter partitions"), { target: { value: "=2" } });
  await waitFor(() => expect(screen.queryByText("day=1")).toBeNull());
  expect(screen.getByText("day=2")).toBeTruthy();
  expect(methods().filter((method) => method === "hive.partitions")).toHaveLength(1);
});

it("does not read partitions of a table without partition keys", async () => {
  await openTable("odd`name");
  await click("Partitions");
  expect(await screen.findByText("This table has no partition keys.")).toBeTruthy();
  expect(methods()).not.toContain("hive.partitions");
});

it("shows the key column only for a table with partition keys", async () => {
  const headers = () => screen.getAllByRole("columnheader").map((header) => header.textContent);
  await openTable("orders");
  expect(headers()).toContain("Key");
  await click("recent");
  await screen.findByText("View SQL");
  expect(headers()).not.toContain("Key");
});

it("filters the columns of a table by name, type or comment", async () => {
  await openTable("orders");
  const filter = (value: string) => fireEvent.input(screen.getByLabelText("Filter columns"), { target: { value } });
  filter("day");
  await waitFor(() => expect(screen.queryByText("bigint")).toBeNull());
  expect(screen.getByText("Partition key")).toBeTruthy();
  filter("order key");
  await waitFor(() => expect(screen.getByText("bigint")).toBeTruthy());
});

it("clears the filters of the columns and the partitions when the user selects a different table", async () => {
  const invoices = { ...orders, name: "invoices" };
  details.push(invoices);
  onTestFinished(() => void details.pop());
  await openTable("invoices");
  for (const [tab, label] of [["Columns", "Filter columns"], ["Partitions", "Filter partitions"]]) {
    await click("orders");
    await screen.findByText("orders", { selector: ".app-name" });
    await click(tab);
    fireEvent.input(await screen.findByLabelText(label), { target: { value: "xyz" } });
    await click("invoices");
    await screen.findByText("invoices", { selector: ".app-name" });
    expect((await screen.findByLabelText<HTMLInputElement>(label)).value).toBe("");
  }
});

it("shows the storage details and the table parameters", async () => {
  await openTable("orders");
  await click("Properties");
  expect(screen.getByText("Location", { selector: "dt" }).nextElementSibling!.textContent).toContain("hdfs://nn/sales/orders");
  expect(rowOf("numFiles").textContent).toContain("7");
});

it("shows the View SQL tab only for a view", async () => {
  await openTable("orders");
  expect(screen.queryByText("View SQL")).toBeNull();
  await click("recent");
  await click("View SQL");
  expect(screen.getByText("SELECT id FROM orders")).toBeTruthy();
  await click("orders");
  await waitFor(() => expect(screen.queryByText("View SQL")).toBeNull());
  expect(rowOf("day").textContent).toContain("Partition key");
});

it("copies the SQL of a view", async () => {
  await openTable("recent");
  await click("View SQL");
  await click("Copy SQL");
  expect(copy).toHaveBeenCalledWith("SELECT id FROM orders");
});

it("opens the location of a table in an HDFS connection", async () => {
  const cluster = { id: "h", name: "HDFS prod", type: "hdfs", url: "http://nn:9870" } as Connection;
  setState({ connections: [cluster], tabs: [], activeTab: null });
  await openTable("orders");
  await click("Open location");
  expect(state.activeTab).toBe("conn:h");
  setState({ connections: [cluster, { ...cluster, id: "h2", name: "HDFS test" }], activeTab: null });
  await click("Open location");
  await click("HDFS test");
  expect(state.activeTab).toBe("conn:h2");
  setState({ connections: [], tabs: [], activeTab: null });
  expect(screen.queryByText("Open location")).toBeNull();
});

it("copies the name, a quoted SELECT statement and the location", async () => {
  await openTable("orders");
  await click("Copy name");
  await click("Copy SELECT");
  await click("Copy location");
  await click("odd`name");
  await waitFor(() => expect(screen.getByText("Copy location").closest("button")!.disabled).toBe(true));
  await click("Copy SELECT");
  expect(copy.mock.calls.map(([text]) => text)).toEqual([
    "sales.orders",
    "SELECT * FROM `sales`.`orders` LIMIT 100",
    "hdfs://nn/sales/orders",
    "SELECT * FROM `sales`.`odd``name` LIMIT 100",
  ]);
});

it("shows and copies the CREATE TABLE statement of a table", async () => {
  await openTable("orders");
  await click("DDL");
  await click("Copy DDL");
  expect(copy.mock.lastCall![0]).toContain("CREATE TABLE `sales`.`orders` (");
  expect(document.querySelector(".hdfs-text")!.textContent).toBe(copy.mock.lastCall![0]);
});

it("clears the selected table when the user changes the database", async () => {
  await openTable("orders");
  await click("staging");
  await screen.findByText("raw_events");
  expect(screen.queryByText("Copy SELECT")).toBeNull();
  await click("sales");
  await screen.findByText("orders");
  expect(screen.queryByText("Copy SELECT")).toBeNull();
});

it("clears the filter of the tables when the user changes the database", async () => {
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await click("sales");
  await screen.findByText("orders");
  fireEvent.input(screen.getByLabelText("Filter tables"), { target: { value: "ord" } });
  await click("staging");
  await screen.findByText("raw_events");
  expect(screen.getByLabelText("Filter tables")).toHaveProperty("value", "");
});

it("shows the error of a table and reads it again on Retry", async () => {
  const answer = call.getMockImplementation()!;
  let broken = true;
  call.mockImplementation(async (method: string, params: unknown) => {
    if (method === "hive.table" && broken) throw "table not found";
    return answer(method, params);
  });
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await click("sales");
  await click("orders");
  await screen.findByText("table not found", {}, { timeout: 3000 });
  broken = false;
  await click("Retry");
  await screen.findByText("Copy SELECT");
});

it("shows an error of the server one time and reads all lists again on Retry", async () => {
  const unreachable = "Cannot connect to the Hive Metastore";
  const answer = call.getMockImplementation()!;
  await openTable("orders");
  await click("Partitions");
  await screen.findByText("day=2");
  call.mockImplementation(async () => { throw unreachable; });
  requestRefresh("conn:c");
  await screen.findByText(unreachable, {}, { timeout: 5000 });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), { timeout: 5000 });
  expect(screen.getAllByText(unreachable)).toHaveLength(1);
  expect(screen.getByText("Copy SELECT")).toBeTruthy();
  call.mockClear();
  call.mockImplementation(answer);
  await click("Retry");
  await waitFor(() => expect(screen.queryByText(unreachable)).toBeNull());
  expect(methods()).toEqual(expect.arrayContaining(["hive.databases", "hive.tables", "hive.table"]));
}, 15_000);

it("does not say that the catalog is empty when the first read fails", async () => {
  call.mockImplementation(async () => { throw "Cannot connect to the Hive Metastore"; });
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await screen.findByText("Cannot connect to the Hive Metastore", {}, { timeout: 5000 });
  expect(screen.queryByText("0 databases")).toBeNull();
}, 10_000);

it("shows a requested table also when the list of the databases fails", async () => {
  const answer = call.getMockImplementation()!;
  call.mockImplementation(async (method: string, params: unknown) => {
    if (method === "hive.databases") throw "no permission";
    return answer(method, params);
  });
  requestTableSelection("c", "sales", "orders");
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await screen.findByText("no permission", {}, { timeout: 5000 });
  expect(screen.getByText("Copy SELECT")).toBeTruthy();
  expect(screen.queryByText("0 databases")).toBeNull();
}, 10_000);

it("reads the catalog of an AWS Glue connection with the Glue methods", async () => {
  const hive = call.getMockImplementation()!;
  call.mockImplementation((method: string, params: { database: string; table: string }) => hive(method.replace("glue.", "hive."), params));
  const glue = { id: "g", name: "g", type: "glue", authType: "none", glue: { region: "eu-west-1", profile: "etl" } } as Connection;
  render(() => <HiveView conn={glue} tabKey="conn:g" />);
  await click("sales");
  await click("orders");
  await click("Partitions");
  await screen.findByText("day=2");
  expect(methods()).toEqual(["glue.databases", "glue.tables", "glue.table", "glue.partitions"]);
  expect(call.mock.calls[0][1]).toMatchObject({ region: "eu-west-1", profile: "etl" });
});

it("closes the database and the table after an edit of the address, but not after a rename", async () => {
  const [edited, setEdited] = createSignal(conn);
  render(() => <HiveView conn={edited()} tabKey="conn:c" />);
  await click("sales");
  await click("orders");
  await screen.findByText("Copy SELECT");
  setEdited({ ...conn, name: "new name" });
  expect(screen.getByText("Copy SELECT")).toBeTruthy();
  setEdited({ ...conn, hive: { uri: "thrift://new:9083" } });
  expect(screen.queryByText("Copy SELECT")).toBeNull();
  expect(screen.queryByText(/tables in/)).toBeNull();
});

const selectedRows = () => [...document.querySelectorAll("tr.selected")].map((r) => r.getAttribute("data-row"));

it("shows a requested table and its database when the view opens after the request", async () => {
  requestTableSelection("c", "sales", "orders");
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await screen.findByText("Copy SELECT");
  await waitFor(() => expect(selectedRows()).toEqual(["sales", "orders"]));
});

it("shows a requested table also when the filters hide it", async () => {
  await openTable("orders");
  fireEvent.input(screen.getByLabelText("Filter databases"), { target: { value: "stag" } });
  fireEvent.input(screen.getByLabelText("Filter tables"), { target: { value: "ord" } });
  requestTableSelection("c", "sales", "recent");
  await waitFor(() => expect(selectedRows()).toEqual(["sales", "recent"]));
});

it("changes the database for a requested table", async () => {
  await openTable("orders");
  requestTableSelection("c", "staging", "raw_events");
  await waitFor(() => expect(selectedRows()).toEqual(["staging", "raw_events"]));
});

it("does not say that a database has no tables when the read of its tables fails", async () => {
  call.mockImplementation(async () => { throw "Cannot connect to the Hive Metastore"; });
  requestTableSelection("c", "sales", "orders");
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await screen.findByText("Could not read the tables", {}, { timeout: 5000 });
  expect(screen.queryByText("0 tables in sales")).toBeNull();
}, 10_000);

it("shows the table 2 before the table 10", async () => {
  const answer = call.getMockImplementation()!;
  call.mockImplementation(async (method: string, params: unknown) =>
    (method === "hive.tables" ? ["raw_1", "raw_10", "raw_2"] : answer(method, params)));
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await click("sales");
  await screen.findByText("raw_10");
  expect(screen.getAllByText(/^raw_/).map((cell) => cell.textContent)).toEqual(["raw_1", "raw_2", "raw_10"]);
});

it("copies a SELECT statement for one partition", async () => {
  partitions = { names: ["day=2025-12-21"], total: 1 };
  await openTable("orders");
  await click("Partitions");
  fireEvent.contextMenu(await screen.findByText("day=2025-12-21"));
  menus.items.find((item) => item.label === "Copy SELECT")!.onClick!();
  expect(copy).toHaveBeenCalledWith("SELECT * FROM `sales`.`orders` WHERE `day` = DATE '2025-12-21' LIMIT 100");
});

it("copies the full name and a SELECT statement from the menu of a table", async () => {
  render(() => <HiveView conn={conn} tabKey="conn:c" />);
  await click("sales");
  fireEvent.contextMenu(await screen.findByText("orders"));
  for (const label of ["Copy Full Name", "Copy SELECT"]) menus.items.find((item) => item.label === label)!.onClick!();
  expect(copy.mock.calls.map(([text]) => text)).toEqual(["sales.orders", "SELECT * FROM `sales`.`orders` LIMIT 100"]);
});

it("copies the names of all columns for a query", async () => {
  await openTable("orders");
  fireEvent.contextMenu(await screen.findByText("id"));
  menus.items.find((item) => item.label === "Copy Column List")!.onClick!();
  expect(copy).toHaveBeenCalledWith("`id`, `day`");
});
