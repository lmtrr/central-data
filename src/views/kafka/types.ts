import type { KafkaConfig } from "./SettingDialog";

export interface KafkaTopic {
  name: string;
  partitions: number;
  replication: number;
  internal: boolean;
  underReplicated: number;
  leaderless: number;
}

export interface KafkaPartition {
  partition: number;
  leader: number | null;
  replicas: number[];
  isr: number[];
  beginOffset: number | null;
  endOffset: number | null;
}

export interface KafkaTopicDetail {
  partitions: KafkaPartition[];
  configs: KafkaConfig[];
  configError?: string;
}

export interface KafkaGroup { groupId: string; state: string | null; members: number | null; lag: number | null }

export interface KafkaGroupPage { groups: KafkaGroup[]; complete: boolean }

export interface KafkaGroupOffset {
  topic: string;
  partition: number;
  committed: number | null;
  end: number | null;
  lag: number | null;
  clientId: string | null;
}

/** The place of a message that the view must show. */
export interface MessagePlace { topic: string; partition: number; offset: number }

export interface KafkaGroupDetail { state: string; coordinator: string | null; offsets: KafkaGroupOffset[] }

export interface KafkaSchema { id: number; version: number; versions: number[]; type: string; schema: string; references: string[] }

export interface KafkaMessage {
  partition: number;
  offset: number;
  timestamp: number | null;
  key: string | null;
  value: string | null;
  headers: { key: string; value: string | null; binary: boolean }[];
  keyBinary: boolean;
  valueBinary: boolean;
  truncated: boolean;
  // The format and the ID of the schema, for example "Avro, ID 5".
  keySchema?: string | null;
  valueSchema?: string | null;
}

export interface KafkaMessagePage {
  messages: KafkaMessage[];
  complete: boolean;
  scanned: number;
  leaderless?: number[];
  registryError?: string | null;
}
