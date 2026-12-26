import { expect, it } from "vitest";
import { connectionFrom, formErrors, formFrom } from "./form";
import type { Connection } from "./types";

const flink: Connection = { id: "f", name: "Flink", type: "flink", url: "http://flink:8081", authType: "none", enabled: true };

it("does not save a wrong port that is in the hidden field of the proxy", () => {
  const saved = formFrom(flink);
  const form = { ...saved, proxyMode: "system" as const, proxyPort: "80a" };
  expect(formErrors(flink, form)).toEqual({});
  expect(connectionFrom(flink, form, saved).proxy).toEqual({ mode: "system" });
});

it("gives the same connection for a form without changes", () => {
  const saved = formFrom(flink);
  expect(connectionFrom(flink, saved, saved)).toEqual({ ...flink, timeoutSec: 15 });
});

const FULL: Partial<Connection>[] = [
  { type: "spark-history", url: "http://s:18080", masterUrl: "http://m:8080", nodeManagerUrl: "http://nm:8042", jobHistoryUrl: "http://j:19888" },
  { type: "yarn", url: "http://rm:8088", yarnUser: "etl", standbyUrl: "http://rm2:8088", jobHistoryUrl: "http://j:19888" },
  { type: "hdfs", url: "http://nn:9870", hdfsUser: "etl", standbyUrl: "http://nn2:9870", dataNodeUrl: "http://dn:9864" },
  { type: "zeppelin", url: "http://z:8080", zeppelinUser: "me", zeppelinAnonymous: false, zeppelinNotify: false, zeppelinNotifySec: 90 },
  { type: "zeppelin", url: "http://z:8080", zeppelinAnonymous: true, zeppelinVersion: "0.12", zeppelinNotify: true, zeppelinNotifySec: 60 },
  { type: "hive", hive: { uri: "thrift://h:9083" } },
  { type: "kafka", authType: "basic", username: "app", kafka: { bootstrapServers: "k:9092", tls: true, saslMechanism: "PLAIN", schemaRegistryUrl: "http://r:8081", registryUsername: "reg" } },
  { type: "glue", glue: { region: "eu-west-1", endpoint: "http://g:4566", profile: "dev" } },
  { type: "emr", emr: { region: "eu-west-1" } },
  { type: "s3", authType: "basic", username: "key", s3: { region: "eu-west-1", bucket: "lake" } },
  { type: "azure", authType: "basic", username: "account", azure: { container: "landing" } },
  { type: "sftp", sftp: { sshHost: "edge" } },
  { type: "local", local: { folder: "/data" } },
  { type: "flink", url: "http://f:8081", tunnel: { sshHost: "jump" }, proxy: { mode: "http", host: "proxy", port: 65535 } },
];

it.each(FULL)("keeps all settings of a connection and removes the spaces around typed text: $type %#", (settings) => {
  const noTimeout = settings.type === "sftp" || settings.type === "local";
  const conn = { id: "c", name: "Name", authType: "none", enabled: true, ...(noTimeout ? {} : { timeoutSec: 20 }), ...settings } as Connection;
  const saved = formFrom(conn);
  const typed = Object.fromEntries(Object.entries(saved)
    .map(([key, value]) => [key, typeof value === "string" && !["proxyMode", "saslMechanism", "zeppelinVersion"].includes(key) ? ` ${value} ` : value])) as typeof saved;
  expect(formErrors(conn, typed)).toEqual({});
  expect(connectionFrom(conn, typed, saved)).toEqual(conn);
});

it.each<[Connection["type"], Partial<ReturnType<typeof formFrom>>, string]>([
  ["flink", { name: " " }, "name"],
  ["flink", { url: " " }, "url"],
  ["flink", { timeoutSec: "0" }, "timeoutSec"],
  ["flink", { basicAuth: true, username: " " }, "username"],
  ["flink", { tunneling: true, sshHost: " " }, "sshHost"],
  ["flink", { proxyMode: "http", proxyHost: " ", proxyPort: "80" }, "proxyHost"],
  ["flink", { proxyMode: "http", proxyHost: "p", proxyPort: "65536" }, "proxyPort"],
  ["zeppelin", { zeppelinAnonymous: false, zeppelinUser: " " }, "zeppelinUser"],
  ["zeppelin", { notifySec: "1m" }, "notifySec"],
  ["hive", { hiveUri: " " }, "hiveUri"],
  ["kafka", { bootstrapServers: " " }, "bootstrapServers"],
  ["s3", { bucket: "s3://lake", region: "r" }, "bucket"],
  ["s3", { bucket: "lake", region: " " }, "region"],
  ["s3", { bucket: "lake", region: "r", tunneling: true, sshHost: "jump" }, "endpoint"],
])("shows an error at the field of a %s connection with %o", (type, change, field) => {
  const conn = { id: "c", name: "Name", type, url: "http://h:1", authType: "none" } as Connection;
  const good = { hiveUri: "thrift://h:9083", bootstrapServers: "k:9092" };
  expect(Object.keys(formErrors(conn, { ...formFrom(conn), ...good, ...change }))).toEqual([field]);
});
