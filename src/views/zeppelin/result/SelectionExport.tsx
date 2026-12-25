import { For } from "solid-js";
import { copyText } from "../../../contextmenu";
import { reportError, reportSuccess } from "../../../status";
import { formats, selectionExport, type Format } from "../../../zeppelin/selectionExport";

async function copy(format: Format, headers: string[], rows: string[][]) {
  try {
    await copyText(selectionExport(format, headers, rows));
    reportSuccess(format === "Spark SQL INSERT" ? "Copied INSERT. Replace target_table before use." : `Copied ${format}`);
  } catch (error) {
    reportError(error);
  }
}

/** Copies the selected cells in a format for code or for a document. */
export default function SelectionExport(props: { headers: string[]; rows: string[][] }) {
  function pick(select: HTMLSelectElement) {
    const format = select.value as Format;
    select.value = "";
    if (format) void copy(format, props.headers, props.rows);
  }
  return (
    <select aria-label="Copy selection as" onChange={(event) => pick(event.currentTarget)}>
      <option value="" disabled selected>Copy as…</option>
      <For each={formats}>{(format) => <option>{format}</option>}</For>
    </select>
  );
}
