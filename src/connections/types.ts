export type ConnectionType = "spark-history" | "yarn" | "hdfs" | "hive" | "kafka" | "s3" | "zeppelin";

export type CreatableConnectionType = "spark-history" | "zeppelin" | "yarn" | "hdfs";

export interface Connection {
  id: string;
  name: string;
  type: ConnectionType;
  url?: string;
  masterUrl?: string;
  nodeManagerUrl?: string;
  jobHistoryUrl?: string;
  username?: string;
  authType: "none" | "basic";
  enabled?: boolean;
  tunnel?: { sshHost: string };
  proxy?: { mode: "none" | "system" | "http"; host?: string; port?: number };
  timeoutSec?: number;
  zeppelinUser?: string;
  zeppelinAnonymous?: boolean;
  zeppelinVersion?: string;
  zeppelinNotify?: boolean;
  zeppelinNotifySec?: number;
  hdfsUser?: string;
  dataNodeUrl?: string;
  // The group that holds the connection in the sidebar. No value means the top level.
  groupId?: string;
  hive?: { uri: string };
  kafka?: { bootstrapServers: string };
  s3?: { region: string; bucket: string; endpoint?: string };
}

export const CONNECTION_TYPE_LABELS: Record<ConnectionType, string> = {
  "spark-history": "Spark",
  yarn: "Hadoop YARN",
  hdfs: "HDFS",
  hive: "Hive Metastore",
  kafka: "Kafka",
  s3: "S3",
  zeppelin: "Zeppelin",
};
