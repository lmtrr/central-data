import { beforeEach, expect, it, vi } from "vitest";
import { setState, state } from "../store";
import { exportConnections, importConnections, parseConnections, serializeConnections } from "./transfer";
import type { Connection } from "./types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const spark: Connection = {
  id: "5b1f0c1e-7a53-4a52-9d55-0c4f6f0a1b11", name: "Prod", type: "spark-history", url: "http://spark:18080", authType: "none", groupId: "g",
};
const group = { id: "g", name: "Team" };
beforeEach(() => { setState({ connections: [], groups: [] }); invoke.mockReset(); });

it("moves connections and groups to a second Mac", async () => {
  setState({ connections: [spark], groups: [group] });
  invoke.mockResolvedValueOnce(true);
  await exportConnections();
  const { text } = invoke.mock.calls[0][1];

  setState({ connections: [], groups: [] });
  invoke.mockResolvedValueOnce(text);
  expect(await importConnections()).toBe(1);
  expect(state.connections).toEqual([{ ...spark, enabled: true }]);
  expect(state.groups).toEqual([group]);
});

it("reads the SSH host of an SFTP connection from its own export", () => {
  const { url: _url, ...rest } = spark;
  const sftp: Connection = { ...rest, type: "sftp", sftp: { sshHost: "me@box:2222" } };
  expect(parseConnections(serializeConnections({ connections: [sftp], groups: [] })).connections).toEqual([sftp]);
});

it("reads the start folder of a local connection from its own export", () => {
  const { url: _url, ...rest } = spark;
  const local: Connection = { ...rest, type: "local", local: { folder: "~/data" } };
  expect(parseConnections(serializeConnections({ connections: [local], groups: [] })).connections).toEqual([local]);
});

it("reads the container and the account of an Azure connection from its own export", () => {
  const { url: _url, ...rest } = spark;
  const azure: Connection = { ...rest, type: "azure", authType: "basic", username: "acct", azure: { container: "data" } };
  expect(parseConnections(serializeConnections({ connections: [azure], groups: [] })).connections).toEqual([azure]);
});

it("reads the endpoint and the tunnel of an S3 connection from its own export", () => {
  const { url: _url, ...rest } = spark;
  const s3: Connection = {
    ...rest, type: "s3", tunnel: { sshHost: "jump" }, s3: { region: "us-east-1", bucket: "logs", endpoint: "http://minio:9000" },
  };
  expect(parseConnections(serializeConnections({ connections: [s3], groups: [] })).connections).toEqual([s3]);
});

it("keeps a connection that is already in the app", async () => {
  invoke.mockResolvedValue(serializeConnections({ connections: [{ ...spark, name: "Old name" }], groups: [group] }));
  setState({ connections: [spark], groups: [group] });
  expect(await importConnections()).toBe(0);
  expect(state.connections).toEqual([spark]);
  expect(state.groups).toEqual([group]);
});

it("writes no secret to the file", () => {
  const leaky = { ...spark, url: "http://me:hidden@spark:18080", password: "hidden" } as Connection;
  const kafka: Connection = {
    ...spark, type: "kafka", url: undefined, kafka: { bootstrapServers: "b:9092", schemaRegistryUrl: "http://me:hidden@registry:8081" },
  };
  const azure: Connection = {
    ...spark, type: "azure", url: undefined, azure: { container: "data", endpoint: "http://me:hidden@azurite:10000/me" },
  };
  const yarn: Connection = { ...spark, type: "yarn", standbyUrl: "http://me:hidden@rm2:8088" };
  const aws = { region: "r", endpoint: "https://me:hidden@aws:4566" };
  const s3: Connection = { ...spark, type: "s3", url: undefined, s3: { ...aws, bucket: "logs" } };
  const glue: Connection = { ...spark, type: "glue", url: undefined, glue: aws };
  const emr: Connection = { ...spark, type: "emr", url: undefined, emr: aws };
  const file = serializeConnections({ connections: [leaky, kafka, azure, yarn, s3, glue, emr], groups: [] });
  expect(file).not.toContain("hidden");
  expect(file).toContain("rm2:8088");
  expect(file).toContain("azurite:10000/me");
  expect(file).toContain("registry:8081");
  expect(file.match(/aws:4566/g)).toHaveLength(3);
});

const fileWith = (change: object) => JSON.stringify({
  format: "central-data-connections", version: 1, groups: [], connections: [{ ...spark, ...change }],
});

it("adds the scheme to the addresses of an HDFS connection only", () => {
  const read = (change: object) => parseConnections(fileWith(change)).connections[0];
  expect(read({ type: "hdfs", url: "nn:9870", dataNodeUrl: "dn:9864", standbyUrl: "nn2:9870" }))
    .toMatchObject({ url: "http://nn:9870", dataNodeUrl: "http://dn:9864", standbyUrl: "http://nn2:9870" });
  expect(read({ type: "yarn", url: "rm:8088" }).url).toBe("rm:8088");
});

it.each([
  ["text that is not JSON", "{"],
  ["a file of a different app", "{}"],
  ["a later version", JSON.stringify({ format: "central-data-connections", version: 2, connections: [], groups: [] })],
  ["an empty list", "[]"],
  ["a file without connections", JSON.stringify({ format: "central-data-connections", version: 1, groups: [] })],
  ["a file without groups", JSON.stringify({ format: "central-data-connections", version: 1, connections: [] })],
  ["a group without a name", JSON.stringify({ format: "central-data-connections", version: 1, connections: [], groups: [{ id: "g", name: " " }] })],
  ["a group without an ID", JSON.stringify({ format: "central-data-connections", version: 1, connections: [], groups: [{ name: "Team" }] })],
  ["a good connection with a bad one", JSON.stringify({ ...JSON.parse(fileWith({})), connections: [spark, null] })],
  ["a list in the place of settings", fileWith({ proxy: [] })],
  ["an unknown connection type", fileWith({ type: "ftp" })],
  ["the ID of the password store", fileWith({ id: "secrets" })],
  ["the ID of a password of a different connection", fileWith({ id: `${spark.id}:zeppelin` })],
  ["a field of a wrong type", fileWith({ url: { host: "spark" } })],
  ["a Kafka connection without servers", fileWith({ type: "kafka", kafka: {} })],
  ["a Hive connection without an address", fileWith({ type: "hive", hive: {} })],
  ["an SFTP connection without a host", fileWith({ type: "sftp", sftp: {} })],
])("refuses %s", (_, text) => expect(() => parseConnections(text)).toThrow());

it("puts the groups of a circle on the top level, because no other group shows them", () => {
  const groups = [{ id: "a", name: "A", parentId: "b" }, { id: "b", name: "B", parentId: "a" }, { id: "c", name: "C", parentId: "a" }];
  expect(parseConnections(serializeConnections({ connections: [], groups })).groups)
    .toEqual([{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C", parentId: "a" }]);
});
