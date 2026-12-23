import { createMemo, createSignal, type Setter, type Signal } from "solid-js";
import type { Connection } from "../connections/types";

/** Changes when an edit makes the connection read another server or account, not on a rename. */
export function serverAddress(conn: Connection): string {
  const { url, tunnel, username, kafka, hive, sftp, local, s3, azure } = conn;
  const aws = conn.glue ?? conn.emr ?? s3;
  return JSON.stringify([
    url, tunnel?.sshHost, kafka?.bootstrapServers, kafka?.schemaRegistryUrl, hive?.uri, sftp?.sshHost, local?.folder,
    // The access key or the storage account in the user name selects the account.
    ...(aws ? [aws.region, aws.endpoint, aws.profile, s3?.bucket, username] : []),
    ...(azure ? [azure.container, azure.endpoint, username] : []),
  ].map((part) => part || null));
}

/** A signal for data of one server. It starts again with its initial value when the address changes. */
export function createServerSignal<T>(conn: () => Connection, initial: T): Signal<T> {
  const address = createMemo(() => serverAddress(conn()));
  const current = createMemo(() => {
    address();
    return createSignal(initial);
  });
  const set = ((value: Parameters<Setter<T>>[0]) => current()[1](value)) as Setter<T>;
  return [() => current()[0](), set];
}
