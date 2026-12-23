import { expect, it } from "vitest";
import { parseHdfsAddress } from "./hdfsAddress";

it.each([
  ["namenode:9870", "http://namenode:9870"],
  [" namenode:9870 ", "http://namenode:9870"],
  ["namenode:9871", "https://namenode:9871"],
  ["namenode:50470", "https://namenode:50470"],
  ["namenode", "http://namenode:9870"],
  ["gateway:8443/gateway/default", "http://gateway:8443/gateway/default"],
  ["gateway/gateway/default", "http://gateway:9870/gateway/default"],
  ["10.0.0.5:9870", "http://10.0.0.5:9870"],
  ["[::1]:9870", "http://[::1]:9870"],
  ["[::1]", "http://[::1]:9870"],
  ["webhdfs://namenode:9870", "http://namenode:9870"],
  ["swebhdfs://namenode", "https://namenode:9871"],
])("reads the NameNode address %s as %s", (text, url) => {
  expect(parseHdfsAddress(text, "nameNode")).toEqual({ url });
});

it.each([
  ["datanode:9864", "http://datanode:9864"],
  ["datanode:9865", "https://datanode:9865"],
  ["datanode:50475", "https://datanode:50475"],
  ["datanode", "http://datanode:9864"],
  ["swebhdfs://datanode", "https://datanode:9865"],
])("reads the DataNode address %s as %s", (text, url) => {
  expect(parseHdfsAddress(text, "dataNode")).toEqual({ url });
});

it.each(["http://namenode", "https://namenode/", "http://namenode:9871", "HTTPS://gateway:8443/gateway/default"])(
  "does not change the full URL %s", (url) => {
    expect(parseHdfsAddress(url, "nameNode")).toEqual({ url });
  });

it("tells which address to enter in place of an RPC address", () => {
  expect(parseHdfsAddress("hdfs://namenode:8020", "nameNode").error).toMatch(/web address of the NameNode.*namenode:9870/);
  expect(parseHdfsAddress("hdfs://datanode:9866", "dataNode").error).toMatch(/web address of the DataNode.*datanode:9864/);
});

it.each([
  "name node:9870", "namenode:port", "namenode:", "namenode:0", "namenode:70000", "::1", "http:/namenode", "ftp://namenode",
  "http://", "http:///namenode", "http://name node", "http://namenode:70000",
])("refuses %s and keeps its text", (text) => {
  expect(parseHdfsAddress(text, "nameNode")).toEqual({ url: text, error: expect.any(String) });
});
