import { expect, it } from "vitest";
import { fullAddress } from "./address";
import type { Connection } from "./types";

const connection = (over: Partial<Connection>): Connection => ({ id: "a", name: "a", type: "yarn", authType: "none", ...over });

it.each<[Partial<Connection>, string]>([
  [{ url: "http://rm:8088/gateway" }, "http://rm:8088/gateway"],
  [{ url: "http://ann:secret@rm:8088/gateway" }, "http://rm:8088/gateway"],
  [{ type: "kafka", kafka: { bootstrapServers: "b1:9092,b2:9092" } }, "b1:9092,b2:9092"],
  [{ type: "hive", hive: { uri: "thrift://m1:9083,thrift://m2:9083" } }, "thrift://m1:9083,thrift://m2:9083"],
  [{ type: "sftp", sftp: { sshHost: "ann@edge" } }, "ann@edge"],
  [{ type: "s3", s3: { region: "eu-west-1", bucket: "logs" } }, "logs"],
  [{ type: "yarn" }, ""],
])("gives the address to copy of %o", (over, address) => {
  expect(fullAddress(connection(over))).toBe(address);
});
