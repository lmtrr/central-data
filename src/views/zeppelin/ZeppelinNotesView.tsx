import { createMemo } from "solid-js";
import { callSidecar } from "../../sidecar";
import { connExtras } from "../../connections/params";
import { cachedQuery, NOTES_STALE_MS } from "../spark/query";
import DataTable, { type Col } from "../../components/DataTable";
import type { Connection } from "../../connections/types";
import type { ZeppelinNoteInfo } from "../../zeppelin/types";
import { openTab } from "../../store";

const COLUMNS: Col<ZeppelinNoteInfo>[] = [
  { id: "path", header: "Path", accessor: (n) => n.path ?? n.name, width: 420 },
  { id: "id", header: "ID", accessor: (n) => n.id, width: 140 },
];

export default function ZeppelinNotesView(props: { conn: Connection; tabKey: string }) {
  const notes = cachedQuery<ZeppelinNoteInfo[]>(
    () => [props.conn.id, "zeppelin.notes"],
    () => callSidecar<ZeppelinNoteInfo[]>(
      "zeppelin.notes", { url: props.conn.url, ...connExtras(props.conn) }, props.conn.id),
    NOTES_STALE_MS,
  );

  const rows = createMemo(() =>
    [...(notes.data() ?? [])].sort((a, b) => (a.path ?? a.name).localeCompare(b.path ?? b.name)),
  );

  return (
    <div class="editor" data-drop-kind="zeppelin" data-drop-conn={props.conn.id} data-drop-path="" data-drop-label="Import notes into Zeppelin">
      <div class="toolbar">
        <span class="muted">Notes on {props.conn.name}</span>
      </div>
      <div
        class="notes-grid"
        onDblClick={(e) => {
          const id = (e.target as HTMLElement).closest("tr.row")?.getAttribute("data-row");
          const n = rows().find((x) => x.id === id);
          if (n) {
            openTab({
              key: `note:${props.conn.id}:${n.id}`,
              kind: "note",
              title: (n.path ?? n.name).split("/").pop() ?? n.name,
              connectionType: "zeppelin",
              connectionId: props.conn.id,
              noteId: n.id,
            });
          }
        }}
      >
        <DataTable
          tableKey={`zeppelin-notes:${props.conn.id}`}
          data={rows()}
          columns={COLUMNS}
          rowKey={(n) => n.id}
          loading={notes.loading()}
          error={notes.error()}
          onRetry={notes.reload}
          emptyText="No notes"
        />
      </div>
    </div>
  );
}
