import { s3Provider } from "./s3Providers";
import type { Connection } from "./types";

function urlHostPort(url: string): { host: string; port: number } | null {
  try {
    const u = new URL(url.includes("://") ? url : `http://${url}`);
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return { host: u.hostname, port };
  } catch {
    return null;
  }
}

/** The host and port that the SSH tunnel of a connection must reach. */
export function tunnelTarget(conn: Connection): { host: string; port: number } | null {
  return urlHostPort((conn.type === "s3" ? conn.s3?.endpoint : conn.url) ?? "");
}

export function connExtras(conn: Connection): Record<string, unknown> {
  return {
    ...(conn.username !== undefined ? { username: conn.username } : {}),
    ...(conn.masterUrl ? { masterUrl: conn.masterUrl } : {}),
    ...(conn.nodeManagerUrl ? { nodeManagerUrl: conn.nodeManagerUrl } : {}),
    ...(conn.jobHistoryUrl ? { jobHistoryUrl: conn.jobHistoryUrl } : {}),
    ...(conn.tunnel ? { tunnel: conn.tunnel } : {}),
    ...(conn.proxy ? { proxy: conn.proxy } : {}),
    ...(conn.timeoutSec ? { timeoutSec: conn.timeoutSec } : {}),
    ...(conn.zeppelinUser !== undefined ? { zeppelinUser: conn.zeppelinUser } : {}),
    ...(conn.zeppelinAnonymous !== undefined ? { zeppelinAnonymous: conn.zeppelinAnonymous } : {}),
    ...(conn.hdfsUser ? { hdfsUser: conn.hdfsUser } : {}),
    ...(conn.sftp ?? {}),
    ...(conn.local ?? {}),
    ...(conn.hive ?? {}),
    ...(conn.glue ?? {}),
    ...(conn.emr ?? {}),
    ...(conn.kafka ?? {}),
    ...(conn.s3 ?? {}),
    ...(conn.azure ?? {}),
    ...(s3Provider(conn.s3?.provider)?.bucketInHost ? { bucketInHost: true } : {}),
    ...(conn.dataNodeUrl ? { dataNodeUrl: conn.dataNodeUrl } : {}),
    ...(conn.standbyUrl ? { standbyUrl: conn.standbyUrl } : {}),
  };
}
