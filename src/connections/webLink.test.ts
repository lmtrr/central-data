import { expect, it } from "vitest";
import type { Connection } from "./types";
import { linkedId } from "./webLink";

const conn = (type: string, url: string, extra = {}) => ({ id: type, type, name: type, url, ...extra }) as Connection;
const FLINK_JOB = "0123456789abcdef0123456789abcdef";

it.each([
  [conn("zeppelin", "http://z:8080/"), "http://z:8080/#/notebook/2ABC/paragraph/p_1?asIframe", "2ABC"],
  [conn("zeppelin", "http://ann:secret@z:8080"), "http://z:8080/#/notebook/2ABC", "2ABC"],
  [conn("zeppelin", "https://gate/zeppelin"), "https://gate/zeppelin/#/notebook/2ABC", "2ABC"],
  [conn("yarn", "http://rm:8088"), "http://RM:8088/cluster/app/application_1700000000000_0042", "application_1700000000000_0042"],
  [conn("yarn", "http://rm:8088"), "http://rm:8088/proxy/application_1700000000000_0042/jobs/", "application_1700000000000_0042"],
  [conn("yarn", "http://rm:8088"), "http://rm:8088/ui2/#/yarn-app/application_1700000000000_0042/info", "application_1700000000000_0042"],
  [conn("yarn", "http://rm1:8088", { standbyUrl: "http://rm2:8088" }), "http://rm2:8088/cluster/app/application_1_0042", "application_1_0042"],
  [conn("spark-history", "http://h:18080"), "http://h:18080/history/application_1_0042/1/stages/", "application_1_0042"],
  [conn("spark-history", "http://h:18080"), "http://h:18080/history/local-1700000000000/jobs/", "local-1700000000000"],
  [conn("spark-master", "http://m:8080"), "http://m:8080/app/?appId=app-20240101000000-0001", "app-20240101000000-0001"],
  [conn("flink", "http://f:8081"), `http://f:8081/#/job/running/${FLINK_JOB}/overview`, FLINK_JOB],
  [conn("flink", "http://f:8081"), `http://f:8081/#/job/${FLINK_JOB}/overview`, FLINK_JOB],
  [conn("yarn", "http://rm:8088"), "http://rm:80888/cluster/app/application_1_0042", undefined],
  [conn("yarn", "http://rm:8088"), "http://rm:8088/cluster/apps", undefined],
  [conn("hdfs", "http://nn:9870"), "http://nn:9870/explorer.html#/data/b%20c%25.csv", "/data/b c%.csv"],
  [conn("hdfs", "http://nn:9870"), "http://nn:9870/explorer.html#/data/100%", "/data/100%"],
  [conn("hdfs", "http://nn:9870"), "http://nn:9870/dfshealth.html#tab-overview", undefined],
])("finds the item of the link %#", (connection, link, id) => {
  expect(linkedId(connection, link)).toBe(id);
});
