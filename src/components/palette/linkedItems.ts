import { storagePlaces } from "../../connections/location";
import type { Connection } from "../../connections/types";
import { linkedId } from "../../connections/webLink";
import { state } from "../../store";
import { openFolder } from "../../viewRequests";
import { queryClient } from "../../views/spark/query";
import { noteListQuery, noteTitle, openNote } from "../../zeppelin/noteList";
import type { ZeppelinNoteInfo } from "../../zeppelin/types";
import { cachedItems } from "./cachedItems";
import { cachedData, openTable, openWithSelection, typeIcon, type PaletteItem } from "./item";

const YARN_APPLICATION_ID = /^application_\d+_\d+$/;
/** The name of a table with its database, for example sales.orders. Spark can put a catalog in front of it. */
const FULL_TABLE_NAME = /^(?:[\w-]+\.)?([\w-]+)\.([\w-]+)$/;

function linkedNote(conn: Connection, id: string): PaletteItem {
  const loaded = queryClient.getQueryData<ZeppelinNoteInfo[]>(noteListQuery(conn).queryKey)?.find((note) => note.id === id);
  const note = loaded ?? { id, name: id };
  return { label: noteTitle(note), hint: `Note · ${conn.name}`, icon: typeIcon(conn.type), run: () => openNote(conn, note) };
}

function linkedApplication(conn: Connection, id: string): PaletteItem {
  return { label: id, hint: `Open in ${conn.name}`, icon: typeIcon(conn.type), run: () => openWithSelection(conn, id) };
}

function linkedFolder(conn: Connection, folder: string): PaletteItem {
  return { label: folder, hint: `Open in ${conn.name}`, icon: typeIcon(conn.type), run: () => openFolder(conn, folder) };
}

function linkedItem(conn: Connection, id: string): PaletteItem {
  if (conn.type === "zeppelin") return linkedNote(conn, id);
  return conn.type === "hdfs" ? linkedFolder(conn, id) : linkedApplication(conn, id);
}

export function linkedItems(link: string): PaletteItem[] {
  return state.connections.filter((conn) => conn.enabled !== false).flatMap((conn) => {
    const id = linkedId(conn, link);
    return id ? [linkedItem(conn, id)] : [];
  });
}

export function storageItems(address: string): PaletteItem[] {
  return storagePlaces(address, state.connections).map(({ conn, folder }) => ({
    label: address,
    hint: `Open in ${conn.name}`,
    icon: typeIcon(conn.type),
    run: () => openFolder(conn, folder),
  }));
}

/** The lists that are loaded can lack an application that a person copied from a log. */
export function applicationIdItems(text: string): PaletteItem[] {
  if (!YARN_APPLICATION_ID.test(text)) return [];
  return state.connections
    .filter((conn) => conn.enabled !== false && (conn.type === "yarn" || conn.type === "spark-history"))
    .filter((conn) => !cachedItems(conn).some((item) => `${item.label} ${item.hint}`.includes(text)))
    .map((conn) => linkedApplication(conn, text));
}

export function fullTableNameItems(text: string): PaletteItem[] {
  // The catalogs keep the names in lower case.
  const [, database, table] = text.replaceAll("`", "").toLowerCase().match(FULL_TABLE_NAME) ?? [];
  if (!table) return [];
  return state.connections.filter((conn) => conn.enabled !== false && (conn.type === "hive" || conn.type === "glue"))
    .filter((conn) => {
      const databases = cachedData<string[]>(conn, `${conn.type}.databases`).flat();
      return databases.length === 0 || databases.includes(database);
    })
    .map((conn) => ({
      label: `${database}.${table}`,
      hint: `Open in ${conn.name}`,
      icon: typeIcon(conn.type),
      run: () => openTable(conn, database, table),
    }));
}
