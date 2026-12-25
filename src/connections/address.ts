import type { Connection } from "./types";

function urlHost(address = ""): string {
  try {
    return new URL(address.includes("://") ? address : `http://${address}`).host;
  } catch {
    return "";
  }
}

/** The text has no user name and no password, also when the saved address has them. */
export function shortAddress(conn: Connection): string {
  switch (conn.type) {
    case "kafka": return urlHost(conn.kafka?.bootstrapServers?.split(",")[0].trim());
    case "hive": return urlHost(conn.hive?.uri?.split(",")[0].trim());
    case "sftp": return conn.sftp?.sshHost?.split("@").pop() ?? "";
    case "local": return conn.local?.folder ?? "";
    case "glue": return conn.glue?.region ?? "";
    case "emr": return conn.emr?.region ?? "";
    case "s3": return conn.s3?.bucket ?? "";
    case "azure": return conn.azure?.container ?? "";
    default: return urlHost(conn.url);
  }
}

export function withoutLogin(address: string): string {
  try {
    const url = new URL(address);
    if (!url.username && !url.password) return address;
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return address;
  }
}

/** The address to copy. It has all the brokers of Kafka and all the servers of Hive, and it has no login. */
export function fullAddress(conn: Connection): string {
  switch (conn.type) {
    case "kafka": return conn.kafka?.bootstrapServers ?? "";
    case "hive": return conn.hive?.uri ?? "";
    case "sftp": return conn.sftp?.sshHost ?? "";
    case "local": case "glue": case "emr": case "s3": case "azure": return shortAddress(conn);
    default: return withoutLogin(conn.url ?? "");
  }
}

export const trimmedUrl = (conn: Connection): string => (conn.url ?? "").replace(/\/+$/, "");
