import { Index, Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import Power from "lucide-solid/icons/power";
import type { BindingRow } from "../../../zeppelin/settings";
import { EmptyTableRow } from "./fields";

export default function BindingsTab(props: { rows: BindingRow[]; restart: (settingId: string) => void }) {
  return (
    <>
      <p class="zs-info">
        Every interpreter of the server is available to every note.
        The default interpreter runs the cells that do not name an interpreter.
        To change it, select the interpreter name in the header of a cell.
      </p>
      <table class="zs-table">
        <colgroup><col style={{ width: "64px" }} /><col style={{ width: "64px" }} /><col /></colgroup>
        <thead><tr><th>Restart</th><th>Default</th><th>Name</th></tr></thead>
        <tbody>
          {/* A row keeps its element and its focus when the loaded settings replace the live interpreters. */}
          <Index each={props.rows} fallback={<EmptyTableRow columns={3} text="No interpreters" />}>
            {(row) => (
              <tr>
                <td>
                  <button class="icon-btn" title={`Restart ${row().name} for this note`} onClick={() => props.restart(row().id)}>
                    <Power size={13} />
                  </button>
                </td>
                <td><Show when={row().isDefault}><Check size={13} role="img" aria-label="Default" /></Show></td>
                <td>
                  {row().name}
                  <span class="zs-tags"> {row().interpreters.join(", ")}</span>
                </td>
              </tr>
            )}
          </Index>
        </tbody>
      </table>
    </>
  );
}
