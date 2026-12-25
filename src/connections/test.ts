import { callSidecar } from "../sidecar";
import { connExtras } from "./params";
import { counted, statusLabel } from "../format";
import type { Connection } from "./types";

export interface TestResult {
  text: string;
  version?: string;
}

export interface TypedSecrets {
  password?: string;
  zeppelinPassword?: string;
  registryPassword?: string;
}

function masterStatusText(status: string | null): string {
  if (status === "ALIVE") return "The master is alive.";
  if (status === "STANDBY") return "This master is in standby.";
  return `The status of the master is ${status ? statusLabel(status) : "unknown"}.`;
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
    case "spark-master": {
      const { status } = await callSidecar<{ status: string | null }>(
        "sparkMaster.state", { baseUrl: conn.url, ...extras }, conn.id);
      return { text: `Connected. ${masterStatusText(status)}` };
    }
    case "yarn": {
      const v = await callSidecar<{ resourceManagerVersion?: string }>(
        "yarn.version",
        { baseUrl: conn.url, ...extras },
        conn.id,
      );
      return { text: `Connected. Hadoop YARN ${v.resourceManagerVersion ?? ""}`.trim(), version: v.resourceManagerVersion };
    }
    case "flink": {
      const v = await callSidecar<{ version: string | null }>("flink.overview", { baseUrl: conn.url, ...extras }, conn.id);
      return { text: `Connected. Flink ${v.version ?? ""}`.trim(), version: v.version ?? undefined };
    }
    case "hdfs": {
      await callSidecar("hdfs.status", { baseUrl: conn.url, path: "/", ...extras }, conn.id);
      return { text: "Connected. The root folder is readable." };
    }
    case "sftp": {
      const home = await callSidecar<{ path: string }>("sftp.home", extras, conn.id);
      return { text: `Connected. The home folder is ${home.path}.` };
    }
    case "local": {
      const start = await callSidecar<{ path: string }>("local.home", extras, conn.id);
      return { text: `The start folder is ${start.path}.` };
    }
    case "hive":
    case "glue": {
      const dbs = await callSidecar<string[]>(`${conn.type}.databases`, extras, conn.id);
      return { text: `Connected. ${counted(dbs.length, "database")}` };
    }
    case "emr": {
      await callSidecar("emr.clusters", extras, conn.id);
      return { text: "Connected." };
    }
    case "kafka": {
      const topics = await callSidecar<unknown[]>("kafka.topics", extras, conn.id);
      if (!conn.kafka?.schemaRegistryUrl) return { text: `Connected. ${counted(topics.length, "topic")}` };
      const subjects = await callSidecar<string[]>("kafka.subjects", extras, conn.id).catch((e) => {
        throw new Error(`Kafka is connected, but the schema registry is not. ${e}`);
      });
      return { text: `Connected. ${counted(topics.length, "topic")}, ${counted(subjects.length, "schema subject")}` };
    }
    case "zeppelin": {
      const v = await callSidecar<{ version: string }>(
        "zeppelin.check",
        { url: conn.url, ...extras },
        conn.id,
      );
      return { text: `Connected. Zeppelin ${v.version}`, version: v.version };
    }
    case "s3":
    case "azure": {
      await callSidecar(`${conn.type}.list`, extras, conn.id);
      return { text: "Connected." };
    }
  }
}
