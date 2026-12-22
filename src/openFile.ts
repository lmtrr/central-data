import { open } from "@tauri-apps/plugin-dialog";
import { reportError } from "./status";
import { openTab } from "./store";

const FILE_EXTENSIONS = ["parquet", "avro", "orc", "csv", "tsv", "json", "jsonl", "ndjson", "gz"];

export async function openLocalFile(): Promise<void> {
  try {
    const path = await open({ filters: [{ name: "Data files", extensions: FILE_EXTENSIONS }] });
    if (typeof path !== "string") return;
    openTab({ key: `file:${path}`, kind: "file", title: path.split("/").pop() ?? path, filePath: path });
  } catch (e) {
    reportError(e);
  }
}
