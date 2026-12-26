import type { InfiniteData } from "@tanstack/solid-query";
import type { Connection } from "../../connections/types";
import { recentItems } from "../../recentItems";
import type { OpenTab } from "../../openTab";
import { state } from "../../store";
import { openTab } from "../../tabs";
import { queryClient } from "../../views/spark/query";
import { noteListQuery, noteTabKey, noteTitle, openNote } from "../../zeppelin/noteList";
import type { ZeppelinNoteInfo } from "../../zeppelin/types";
import { cachedData, openTable, openWithSelection, typeIcon, type PaletteItem } from "./item";

const ZEPPELIN_TRASH_FOLDER = "~Trash";

/** An open item is in the results as a tab. */
export function closedRecentItems(): OpenTab[] {
  const openKeys = new Set(state.tabs.map((tab) => tab.key));
  return recentItems().filter((item) => !openKeys.has(item.key));
}

function recentNoteItems(conn: Connection): PaletteItem[] {
  return closedRecentItems().filter((item) => item.kind === "note" && item.connectionId === conn.id).map((note) => ({
    label: note.title,
    hint: `Note · ${conn.name}`,
    icon: typeIcon(conn.type),
    run: () => openTab(note),
  }));
}

function noteItems(conn: Connection): PaletteItem[] {
  const notes = queryClient.getQueryData<ZeppelinNoteInfo[]>(noteListQuery(conn).queryKey);
  // After a start of the app, the list is not loaded.
  if (!notes) return recentNoteItems(conn);
  return notes.flatMap((note) => {
    const folders = (note.path ?? note.name).split("/").filter(Boolean).slice(0, -1);
    if (folders[0] === ZEPPELIN_TRASH_FOLDER) return [];
    const hint = ["Note", folders.join("/"), conn.name].filter(Boolean).join(" · ");
    return [{ label: noteTitle(note), hint, icon: typeIcon(conn.type), tabKey: noteTabKey(conn.id, note.id), run: () => openNote(conn, note) }];
  });
}

interface CachedApplication {
  id: string;
  name?: string | null;
}

function applicationItems(conn: Connection, kind: string, apps: CachedApplication[]): PaletteItem[] {
  const unique = new Map(apps.map((app) => [app.id, app]));
  return [...unique.values()].map((app) => ({
    label: app.name || app.id,
    hint: `${kind} · ${app.id} · ${conn.name}`,
    icon: typeIcon(conn.type),
    run: () => openWithSelection(conn, app.id),
  }));
}

function topicItems(conn: Connection): PaletteItem[] {
  // The view hides the internal topics by default.
  const topics = cachedData<{ name: string; internal: boolean }[]>(conn, "kafka.topics").flat().filter((t) => !t.internal);
  const names = new Set(topics.map((topic) => topic.name));
  const hint = `Kafka topic · ${conn.name}`;
  const icon = typeIcon(conn.type);
  return [...names].map((name) => ({
    label: name,
    hint,
    icon,
    run: () => openWithSelection(conn, name),
  }));
}

/** The cache has one list of tables for each database that the user opened. */
function tableItems(conn: Connection): PaletteItem[] {
  const lists = queryClient.getQueriesData<string[]>({ queryKey: [conn.id, `${conn.type}.tables`] });
  const icon = typeIcon(conn.type);
  return lists.flatMap(([key, tables]) => {
    const { database } = key[2] as { database: string };
    const hint = `Table · ${database} · ${conn.name}`;
    return (tables ?? []).map((table) => ({
      label: table,
      hint,
      icon,
      run: () => openTable(conn, database, table),
    }));
  });
}

/** Reads only the query cache. A request can cause a keychain prompt. */
export function cachedItems(conn: Connection): PaletteItem[] {
  if (conn.enabled === false) return [];
  if (conn.type === "zeppelin") return noteItems(conn);
  if (conn.type === "spark-history") {
    return applicationItems(conn, "Spark application", cachedData<CachedApplication[]>(conn, "spark.applications").flat());
  }
  if (conn.type === "yarn") {
    return applicationItems(conn, "YARN application", cachedData<CachedApplication[]>(conn, "yarn.applications").flat());
  }
  if (conn.type === "spark-master") {
    const states = cachedData<{ applications: CachedApplication[] }>(conn, "sparkMaster.state");
    return applicationItems(conn, "Spark Standalone application", states.flatMap((s) => s.applications));
  }
  if (conn.type === "kafka") return topicItems(conn);
  if (conn.type === "hive" || conn.type === "glue") return tableItems(conn);
  if (conn.type === "flink") {
    return applicationItems(conn, "Flink job", cachedData<CachedApplication[]>(conn, "flink.jobs").flat());
  }
  if (conn.type === "emr") {
    const lists = cachedData<InfiniteData<{ clusters: CachedApplication[] }>>(conn, "emr.clusters");
    return applicationItems(conn, "EMR cluster", lists.flatMap((l) => l.pages).flatMap((page) => page.clusters));
  }
  return [];
}
