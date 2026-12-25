export type ConnectionType = "spark-history" | "spark-master" | "yarn" | "flink" | "hdfs" | "sftp" | "local" | "hive" | "glue" | "emr" | "kafka" | "s3" | "azure" | "zeppelin";

/** The types that show a tree of files and folders with paths. */
export type FileSystemType = Extract<ConnectionType, "hdfs" | "sftp" | "local">;
export type WritableFileSystemType = Exclude<FileSystemType, "local">;

/** The types that show the objects of one bucket or container. */
export type ObjectStoreType = Extract<ConnectionType, "s3" | "azure">;

export const SASL_MECHANISMS = ["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"] as const;
export type SaslMechanism = (typeof SASL_MECHANISMS)[number];

export type S3ProviderId = "cos" | "oss" | "r2" | "spaces" | "gcs" | "linode" | "minio" | "yandex";

export interface AwsSettings { region: string; endpoint?: string; profile?: string }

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
  // Only a connection test has an id. Its tunnel is separate from the tunnel of the connection.
  tunnel?: { sshHost: string; id?: string };
  proxy?: { mode: "none" | "system" | "http"; host?: string; port?: number };
  timeoutSec?: number;
  zeppelinUser?: string;
  zeppelinAnonymous?: boolean;
  zeppelinVersion?: string;
  zeppelinNotify?: boolean;
  zeppelinNotifySec?: number;
  hdfsUser?: string;
  yarnUser?: string;
  dataNodeUrl?: string;
  // The second ResourceManager of a YARN connection, or the second NameNode of an HDFS connection.
  standbyUrl?: string;
  // The keychain can still have a password of a login that the connection does not use now.
  secretsLeft?: boolean;
  // The group that holds the connection in the sidebar. No value means the top level.
  groupId?: string;
  sftp?: { sshHost: string };
  local?: { folder?: string };
  hive?: { uri: string };
  // The access keys of Glue, EMR and S3 are in username and in the keychain.
  glue?: AwsSettings;
  emr?: AwsSettings;
  // The SASL user name is in username, and the SASL password is in the keychain.
  kafka?: {
    bootstrapServers: string; tls?: boolean; saslMechanism?: SaslMechanism;
    // The password of the registry is in the keychain.
    schemaRegistryUrl?: string; registryUsername?: string;
  };
  s3?: AwsSettings & { bucket: string; provider?: S3ProviderId };
  // The storage account is in username, and the account key or the SAS token is in the keychain.
  azure?: { container: string; endpoint?: string };
}

export const CONNECTION_TYPE_LABELS: Record<ConnectionType, string> = {
  "spark-history": "Spark",
  "spark-master": "Spark Standalone",
  yarn: "Hadoop YARN",
  flink: "Flink",
  hdfs: "HDFS",
  sftp: "SFTP",
  local: "Local",
  hive: "Hive Metastore",
  glue: "AWS Glue",
  emr: "AWS EMR",
  kafka: "Kafka",
  s3: "S3",
  azure: "Azure Blob Storage",
  zeppelin: "Zeppelin",
};
