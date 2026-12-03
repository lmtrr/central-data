import { open } from "@tauri-apps/plugin-dialog";
import { createSignal } from "solid-js";
import QueryView from "../components/QueryView";

const FILE_EXTENSIONS = ["parquet", "avro", "orc", "csv"];

export default function FilesView() {
  const [path, setPath] = createSignal("");

  async function pick() {
    const selected = await open({
      filters: [{ name: "Data files", extensions: FILE_EXTENSIONS }],
    });
    if (typeof selected === "string") setPath(selected);
  }

  return (
    <QueryView
      title="Files"
      method="file.preview"
      fields={[
        { key: "limit", label: "Row limit", placeholder: "100" },
      ]}
      extraParams={() => ({ path: path() })}
      schema={(result) => (result as { schema?: { name: string }[] }).schema}
    >
      <label>
        File
        <input value={path()} placeholder="Pick a file" onInput={(e) => setPath(e.currentTarget.value)} />
      </label>
      <button type="button" class="run" onClick={pick}>Browse…</button>
    </QueryView>
  );
}
