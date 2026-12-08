import { callSidecar } from "../sidecar";
import { connExtras } from "./params";
import type { Connection } from "./types";

export interface TestResult {
  text: string;
  version?: string;
}

export interface TypedSecrets {
  password?: string;
  zeppelinPassword?: string;
}

export async function testConnection(conn: Connection, typed: TypedSecrets = {}): Promise<TestResult> {
  const extras = { ...connExtras(conn), ...typed };
  switch (conn.type) {
    case "spark-history": {
      const v = await callSidecar<{ spark: string }>(
        "spark.version",
        { baseUrl: conn.url, ...extras },
        conn.id,
      );
      return { text: `Connected. Spark ${v.spark}`, version: v.spark };
    }
    case "yarn": {
      const v = await callSidecar<{ resourceManagerVersion?: string }>(
        "yarn.version",
        { baseUrl: conn.url, ...extras },
        conn.id,
      );
      return { text: `Connected. Hadoop YARN ${v.resourceManagerVersion ?? ""}`.trim(), version: v.resourceManagerVersion };
    }
    case "hdfs": {
      await callSidecar("hdfs.status", { baseUrl: conn.url, path: "/", ...extras }, conn.id);
      return { text: "Connected. The root folder is readable." };
    }
    case "hive": {
      const dbs = await callSidecar<string[]>("hive.databases", { uri: conn.hive?.uri, ...extras });
      return { text: `Connected. ${dbs.length} databases` };
    }
    case "kafka": {
      const topics = await callSidecar<unknown[]>(
        "kafka.topics",
        { bootstrapServers: conn.kafka?.bootstrapServers, ...extras },
      );
      return { text: `Connected. ${topics.length} topics` };
    }
    case "zeppelin": {
      const v = await callSidecar<{ version: string }>(
        "zeppelin.version",
        { url: conn.url, ...extras },
        conn.id,
      );
      return { text: `Connected. Zeppelin ${v.version}`, version: v.version };
    }
    case "s3": {
      await callSidecar("s3.list", {
        bucket: conn.s3?.bucket,
        region: conn.s3?.region,
        endpoint: conn.s3?.endpoint,
        ...extras,
      });
      return { text: "Connected." };
    }
  }
}
