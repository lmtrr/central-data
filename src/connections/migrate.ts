import { withHdfsUrls } from "./serviceAddress";
import type { Connection } from "./types";

/** Fills in the settings that an older version of the app did not save. */
export function migrateConnection(c: Connection): Connection {
  const out = { ...c, enabled: c.enabled !== false };
  if (c.type === "zeppelin") {
    if (c.zeppelinAnonymous === undefined) out.zeppelinAnonymous = true;
    if (c.zeppelinNotify === undefined) out.zeppelinNotify = true;
    if (c.zeppelinNotifySec === undefined) out.zeppelinNotifySec = 60;
  }
  return withHdfsUrls(out);
}
