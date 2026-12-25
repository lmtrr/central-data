import type { Connection } from "../../connections/types";

export function connectionParams(conn: Connection) {
  return { bootstrapServers: conn.kafka?.bootstrapServers };
}

// These params are in the key of the cache, so a new address does not show the old schemas.
export const registryParams = (conn: Connection) => ({ schemaRegistryUrl: conn.kafka?.schemaRegistryUrl });
