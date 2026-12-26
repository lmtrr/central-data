import { counted } from "./format";
import { invoke } from "@tauri-apps/api/core";
import type { RowSource } from "./components/table/columns";
import { exportInParts } from "./exportFile";
import { reportError, reportSuccess } from "./status";

export const EXPORT_BATCH_SIZE = 10000;

export interface CsvColumn<T> { header: string; accessor: (row: T) => unknown }

export async function exportCsv<T>(rows: RowSource<T>, columns: CsvColumn<T>[], signal?: AbortSignal) {
  try {
    const { default: papa } = await import("papaparse");
    if (signal?.aborted) return;
    const options = {
      escapeFormulae: /^[=+@\t\r]|^-(?!\d+(\.\d+)?(e[+-]?\d+)?$)/i,
      // Many readers skip an empty line, so the row of one empty value would be lost.
      quotes: (value: unknown) => columns.length === 1 && value === "",
    };
    const header = papa.unparse([columns.map(c => c.header)], options);
    const encode = (i: number) => {
      const batch = rows.slice(i, i + EXPORT_BATCH_SIZE);
      return papa.unparse(batch.map(row => columns.map(c => String(c.accessor(row) ?? ""))), options);
    };
    if (rows.length <= EXPORT_BATCH_SIZE) {
      if (!await invoke<boolean>("export_result_csv", { csv: header + "\r\n" + encode(0) })) return;
    } else {
      const saved = await exportInParts("start_csv", {}, async (append) => {
        for (let i = 0; i < rows.length; i += EXPORT_BATCH_SIZE) {
          if (signal?.aborted) return false;
          await append((i ? "" : header) + "\r\n" + encode(i));
        }
        return !signal?.aborted;
      });
      if (!saved) return;
    }
    reportSuccess(`Exported ${counted(rows.length, "row")}`);
  } catch (error) { reportError(error); }
}
