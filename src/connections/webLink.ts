import { withoutLogin } from "./address";
import type { Connection, ConnectionType } from "./types";

/** The part of a link after the address of the server. The first group is the id of the item. */
const LINKED_ITEMS: Partial<Record<ConnectionType, RegExp>> = {
  zeppelin: /^\/(?:\?[^#]*)?#\/notebook\/([^/?]+)/,
  yarn: /^\/.*?\b(application_\d+_\d+)/,
  "spark-history": /^\/history\/([^/?#]+)/,
  "spark-master": /^\/app\/?\?(?:.*&)?appId=([^&#]+)/,
  hdfs: /^\/explorer\.html(?:\?[^#]*)?#(\/.*)/,
  flink: /^\/(?:\?[^#]*)?#\/job\/(?:running\/|completed\/)?([0-9a-f]{32})/,
};

/** A file name can have a percent sign, and a link that a person typed can have it without the encoding. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Finds the id of the note, the application or the job, or the HDFS path, in a link of the web page of the server. */
export function linkedId(conn: Connection, link: string): string | undefined {
  const pattern = LINKED_ITEMS[conn.type];
  if (!pattern) return undefined;
  for (const url of [conn.url, conn.standbyUrl]) {
    const base = withoutLogin(url ?? "").replace(/\/+$/, "").toLowerCase();
    const id = base && link.toLowerCase().startsWith(base) ? link.slice(base.length).match(pattern)?.[1] : undefined;
    if (id) return decoded(id);
  }
  return undefined;
}
