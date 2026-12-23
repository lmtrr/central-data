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
