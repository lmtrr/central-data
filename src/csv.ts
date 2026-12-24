import { counted } from "./format";
import { invoke } from "@tauri-apps/api/core";
import type { RowSource } from "./components/DataTable";
import { reportError, reportSuccess } from "./status";

export const EXPORT_BATCH_SIZE = 10000;

export interface CsvColumn<T> { header: string; accessor: (row: T) => unknown }

export async function exportCsv<T>(rows: RowSource<T>, columns: CsvColumn<T>[], signal?: AbortSignal) {
  try {
    const { default: papa } = await import("papaparse");
    if (signal?.aborted) return;
    const options = { escapeFormulae: /^[=+@\t\r]|^-(?!\d+(\.\d+)?(e[+-]?\d+)?$)/i };
    const header = papa.unparse([columns.map(c => c.header)], options);
    const encode = (i: number) => {
      const batch = rows.slice(i, i + EXPORT_BATCH_SIZE);
      return papa.unparse(batch.map(row => columns.map(c => String(c.accessor(row) ?? ""))), options);
    };
    if (rows.length <= EXPORT_BATCH_SIZE) {
      if (!await invoke<boolean>("export_result_csv", { csv: header + "\r\n" + encode(0) })) return;
    } else {
      const id = await invoke<number | null>("start_csv");
      if (id == null) return;
      try {
        for (let i = 0; i < rows.length; i += EXPORT_BATCH_SIZE) {
          if (signal?.aborted) break;
          await invoke("append_csv", { id, csv: (i ? "" : header) + "\r\n" + encode(i) });
        }
      } catch (error) {
        await invoke("finish_csv", { id, commit: false });
        throw error;
      }
      const commit = !signal?.aborted;
      await invoke("finish_csv", { id, commit });
      if (!commit) return;
    }
    reportSuccess(`Exported ${counted(rows.length, "row")}`);
  } catch (error) { reportError(error); }
}
