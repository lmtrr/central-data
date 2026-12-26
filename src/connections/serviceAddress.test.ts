import { expect, it } from "vitest";
import { parseAddress, type ServiceName } from "./serviceAddress";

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
  expect(parseAddress(text, "nameNode")).toEqual({ url });
});

it.each([
  ["datanode:9864", "http://datanode:9864"],
  ["datanode:9865", "https://datanode:9865"],
  ["datanode:50475", "https://datanode:50475"],
  ["datanode", "http://datanode:9864"],
  ["swebhdfs://datanode", "https://datanode:9865"],
])("reads the DataNode address %s as %s", (text, url) => {
  expect(parseAddress(text, "dataNode")).toEqual({ url });
});

it.each(["http://namenode", "https://namenode/", "http://namenode:9871", "HTTPS://gateway:8443/gateway/default"])(
  "does not change the full URL %s", (url) => {
    expect(parseAddress(url, "nameNode")).toEqual({ url });
  });

it("tells which address to enter in place of an RPC address", () => {
  expect(parseAddress("hdfs://namenode:8020", "nameNode").error).toMatch(/web address of the NameNode.*namenode:9870/);
  expect(parseAddress("hdfs://datanode:9866", "dataNode").error).toMatch(/web address of the DataNode.*datanode:9864/);
});

it.each([
  "name node:9870", "namenode:port", "namenode:", "namenode:0", "namenode:70000", "::1", "http:/namenode", "ftp://namenode",
  "http://", "http:///namenode", "http://name node", "http://namenode:70000",
])("refuses %s and keeps its text", (text) => {
  expect(parseAddress(text, "nameNode")).toEqual({ url: text, error: expect.any(String) });
});

it.each<[ServiceName, string, string]>([
  ["sparkHistory", "spark", "http://spark:18080"],
  ["zeppelin", "zeppelin", "http://zeppelin:8080"],
  ["sparkMaster", "master", "http://master:8080"],
  ["resourceManager", "rm", "http://rm:8088"],
  ["resourceManager", "rm:8090", "https://rm:8090"],
  ["nodeManager", "nm", "http://nm:8042"],
  ["nodeManager", "nm:8044", "https://nm:8044"],
  ["jobHistory", "jh", "http://jh:19888"],
  ["jobHistory", "jh:19890", "https://jh:19890"],
  ["flink", "flink", "http://flink:8081"],
  ["schemaRegistry", "registry", "http://registry:8081"],
  ["resourceManager", "rm:9000/yarn", "http://rm:9000/yarn"],
  ["resourceManager", "https://rm", "https://rm"],
  ["kafkaBroker", "broker", "broker:9092"],
  ["kafkaBroker", " b1:9093 , b2,[::1],[::1]:9094 ", "b1:9093,b2:9092,[::1]:9092,[::1]:9094"],
  ["hiveMetastore", "metastore", "thrift://metastore:9083"],
  ["hiveMetastore", "thrift://m1, m_2:9084,THRIFT://[::1]:9083/", "thrift://m1:9083,thrift://m_2:9084,thrift://[::1]:9083"],
  ["hiveMetastore", "metastore:0009083", "thrift://metastore:9083"],
])("reads the %s address %s as %s", (service, text, url) => {
  expect(parseAddress(text, service)).toEqual({ url });
});

it("tells which address to enter in place of the RPC address of a Spark master", () => {
  expect(parseAddress("spark://master:7077", "sparkMaster").error).toMatch(/^spark:\/\/ is the RPC address.*Spark master.*master:8080/);
});

it.each<[ServiceName, string]>([
  ["resourceManager", "ftp://rm:8088"], ["resourceManager", "hdfs://rm:8088"], ["flink", "webhdfs://flink:8081"],
])("refuses the scheme of the %s address %s", (service, text) => {
  expect(parseAddress(text, service)).toEqual({ url: text, error: expect.stringMatching(/^Enter a valid address, for example /) });
});

it.each([
  "http://broker:9092", "SASL_SSL://broker:9092", "bro ker:9092", "b1:9092 b2:9092", "broker:port", "broker:0", "b1:9092,b2:70000", "broker/a", ",",
])("refuses the Kafka servers %s", (text) => {
  expect(parseAddress(text, "kafkaBroker")).toEqual({ url: text, error: "Enter host:port, for example broker:9092" });
});

it.each(["http://metastore:9083", "thrift://m1,ftp://m2", "thrift://metastore:70000", "thrift://metastore/db", "thrift://"])(
  "refuses the metastore address %s", (text) => {
    expect(parseAddress(text, "hiveMetastore")).toEqual({ url: text, error: "Enter host:port, for example metastore:9083" });
  });

it.each<[ServiceName, string, string]>([
  ["nameNode", "http://nn:9870/dfshealth.html#tab-overview", "http://nn:9870"],
  ["nameNode", "nn:9870/explorer.html#/data/raw", "http://nn:9870"],
  ["nameNode", "http://nn:9870/index.html", "http://nn:9870"],
  ["dataNode", "http://dn:9864/datanode.html", "http://dn:9864"],
  ["zeppelin", "http://zeppelin:8080/#/notebook/2A94M5J1Z", "http://zeppelin:8080"],
  ["zeppelin", "https://gateway/zeppelin/#/", "https://gateway/zeppelin"],
  ["resourceManager", "http://rm:8088/cluster/apps/RUNNING", "http://rm:8088"],
  ["resourceManager", "http://rm:8088/cluster", "http://rm:8088"],
  ["resourceManager", "http://rm:8088/cluster/cluster", "http://rm:8088"],
  ["resourceManager", "http://rm:8088/ui2/#/cluster-overview", "http://rm:8088"],
  ["resourceManager", "http://rm:8088/ui2/index.html#/cluster-overview", "http://rm:8088"],
  ["resourceManager", "https://gateway/yarn/cluster/apps?user=ann", "https://gateway/yarn"],
  ["nodeManager", "http://nm:8042/node/node", "http://nm:8042"],
  ["nodeManager", "http://nm:8042/node/allApplications", "http://nm:8042"],
  ["jobHistory", "http://jh:19888/jobhistory/app", "http://jh:19888"],
  ["sparkHistory", "http://spark:18080/?showIncomplete=false", "http://spark:18080"],
  ["sparkHistory", "http://spark:18080?x=1", "http://spark:18080"],
  ["sparkHistory", "http://spark:18080/history/application_1_1/jobs/", "http://spark:18080"],
  ["sparkHistory", "http://spark:18080/history/application_1700000000000_0042/1/jobs/", "http://spark:18080"],
  ["sparkHistory", "http://spark:18080/history/app-20261224101500-0001/stages/?id=3", "http://spark:18080"],
  ["sparkHistory", "http://spark:18080/history/local-1700000000000", "http://spark:18080"],
  ["sparkHistory", "http://spark:18080/history/spark-0123456789abcdef0123456789abcdef/jobs/", "http://spark:18080"],
  ["sparkHistory", "http://spark:18080/history/spark-application-1700000000000/jobs/", "http://spark:18080"],
  ["sparkHistory", "https://gateway/history/history/application_1_1/jobs/", "https://gateway/history"],
  ["sparkMaster", "http://master:8080/app/?appId=app-1", "http://master:8080"],
  ["flink", "http://flink:8081/#/job/running", "http://flink:8081"],
])("reads the %s page address %s from the browser as %s", (service, text, url) => {
  expect(parseAddress(text, service)).toEqual({ url });
});

it.each<[ServiceName, string, string]>([
  ["nameNode", "https://knox:8443/gateway/sandbox/webhdfs/v1", "https://knox:8443/gateway/sandbox"],
  ["nameNode", "namenode:9870/webhdfs/v1/data/raw?op=LISTSTATUS", "http://namenode:9870"],
  ["dataNode", "http://dn:9864/webhdfs/v1/", "http://dn:9864"],
  ["resourceManager", "https://knox:8443/gateway/sandbox/yarn/ws/v1/cluster/info", "https://knox:8443/gateway/sandbox/yarn"],
  ["nodeManager", "http://nm:8042/ws/v1/node", "http://nm:8042"],
  ["jobHistory", "http://jh:19888/ws/v1/history/info", "http://jh:19888"],
  ["sparkHistory", "http://spark:18080/api/v1/applications?limit=1", "http://spark:18080"],
])("removes the path of the REST API from the %s address %s", (service, text, url) => {
  expect(parseAddress(text, service)).toEqual({ url });
});

it.each<[ServiceName, string]>([
  ["nameNode", "https://gateway/webhdfs/v10"],
  ["sparkHistory", "https://gateway/api/v1-spark"],
  ["resourceManager", "https://gateway/cluster-a/yarn"],
  ["resourceManager", "https://knox:8443/gateway/cluster/yarn"],
  ["resourceManager", "https://gateway/yarn/cluster"],
  ["nodeManager", "https://gateway/yarn/node"],
  ["jobHistory", "https://knox:8443/gateway/sandbox/jobhistory"],
  ["sparkHistory", "https://gateway/history-prod"],
  ["sparkHistory", "https://gateway/history"],
  ["sparkHistory", "https://gateway/history/spark-prod"],
  ["sparkHistory", "https://gateway/history/app-team/shs"],
  ["sparkHistory", "https://gateway/history/local-dev"],
  ["resourceManager", "https://gateway/ui2/yarn"],
  ["sparkMaster", "https://gateway/app/spark"],
])("does not cut the path of a proxy from the %s address %s", (service, url) => {
  expect(parseAddress(url, service)).toEqual({ url });
});

it.each(["http://ann:secret@namenode:9870", "ann:secret@namenode:9870", "http://ann@namenode:9870"])(
  "refuses the login in %s, because the app saves addresses without encryption", (text) => {
    expect(parseAddress(text, "nameNode").error).toBe("Do not put a login in the address. Enter it in the fields for the login.");
  });
