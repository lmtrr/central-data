import { expect, it } from "vitest";
import { pathInConnection, storagePlaces } from "./location";
import type { Connection } from "./types";

const conn = (id: string, type: string, extra = {}) => ({ id, type, name: id, ...extra }) as Connection;
const connections = [
  conn("cluster-a", "hdfs", { url: "http://nn:9870" }), conn("cluster-b", "hdfs"), conn("off", "hdfs", { enabled: false }),
  conn("lake", "s3", { s3: { bucket: "lake", region: "r" } }), conn("other", "s3", { s3: { bucket: "other", region: "r" } }),
  conn("blobs", "azure", { username: "acct", azure: { container: "data" } }),
  conn("same-container", "azure", { username: "other", azure: { container: "data" } }),
];
const places = (location: string | null) => storagePlaces(location, connections).map((p) => [p.conn.id, p.folder]);

it("offers each enabled HDFS cluster for an HDFS location", () => {
  expect(places("hdfs://prod/warehouse/day=2024-01-01%3A00")).toEqual([
    ["cluster-a", "/warehouse/day=2024-01-01%3A00"], ["cluster-b", "/warehouse/day=2024-01-01%3A00"],
  ]);
});

it("offers only the connection with the bucket of an S3 location", () => {
  expect(places("s3a://lake/db/orders")).toEqual([["lake", "db/orders/"]]);
  expect(places("gs://lake/db")).toEqual([["lake", "db/"]]);
  expect(places("s3://lake")).toEqual([["lake", ""]]);
});

it("offers only the connection with the container and the account of an Azure location", () => {
  expect(places("abfss://data@acct.dfs.core.windows.net/db/orders")).toEqual([["blobs", "db/orders/"]]);
  expect(places("wasb://data@acct.blob.core.windows.net")).toEqual([["blobs", ""]]);
  expect(places("abfs://logs@acct.dfs.core.windows.net/db")).toEqual([]);
});

it("offers nothing for a different storage or no location", () => {
  expect(places("abfss://data@x.net/orders")).toEqual([]);
  expect(places(null)).toEqual([]);
});

it.each([
  ["cluster-a", "hdfs://nn:8020/warehouse/orders", "/warehouse/orders"], ["cluster-a", "swebhdfs://nn/a", "/a"],
  ["cluster-a", "http://nn:9870/explorer.html#/data/b%20c", "/data/b c"], ["cluster-a", "http://other:9870/explorer.html#/data", null],
  ["cluster-a", "hdfs:///tmp", "/tmp"], ["cluster-a", "/data/a.csv", "/data/a.csv"], ["cluster-a", "s3a://lake/db", null],
  ["lake", "s3a://lake/db/orders", "/db/orders"], ["lake", "db/orders", "db/orders"], ["lake", "s3://other/db", null],
  ["blobs", "abfss://data@acct.dfs.core.windows.net/db", "/db"], ["blobs", "abfss://data@other.dfs.core.windows.net/db", null],
])("finds the path in %s for the address %s", (id, address, path) => {
  expect(pathInConnection(address, connections.find((c) => c.id === id)!)).toBe(path);
});
