import { For } from "solid-js";
import Minus from "lucide-solid/icons/minus";
import Plus from "lucide-solid/icons/plus";
import type { ZeppelinInterpreterProperty } from "../../../zeppelin/types";
import { EmptyTableRow, PropertyEditor } from "./fields";
import { askNewName } from "./names";

type Properties = Record<string, ZeppelinInterpreterProperty>;

export default function PropertyTable(props: { properties: Properties; onChange: (properties: Properties) => void }) {
  const all = () => props.properties;

  function set(key: string, patch: Partial<ZeppelinInterpreterProperty>) {
    props.onChange({ ...all(), [key]: { ...(all()[key] ?? { name: key }), ...patch } });
  }

  function remove(key: string) {
    const next = { ...all() };
    delete next[key];
    props.onChange(next);
  }

  async function add() {
    const name = await askNewName("New property", (n) => Object.hasOwn(all(), n));
    if (name) set(name, { name, value: "", type: "string", description: "" });
  }

  return (
    <>
      <div class="zs-subhead">Properties
        <button class="icon-btn" title="Add property" onClick={() => void add()}><Plus size={12} /></button>
      </div>
      <div class="zs-props-wrap">
        <table class="zs-table zs-props">
          <colgroup>
            <col class="c-name" /><col class="c-value" /><col class="c-type" /><col /><col class="c-act" />
          </colgroup>
          <thead><tr><th>Name</th><th>Value</th><th>Type</th><th>Description</th><th /></tr></thead>
          <tbody>
            <For each={Object.keys(all())} fallback={<EmptyTableRow columns={5} text="No properties" />}>
              {(key) => {
                const p = () => all()[key] ?? {};
                return (
                  <tr>
                    <td title={p().name ?? key}>{p().name ?? key}</td>
                    <td title={p().type === "password" ? undefined : String(p().value ?? "")}>
                      <PropertyEditor label={p().name ?? key} property={p()} onChange={(value) => set(key, { value })} />
                    </td>
                    <td title={p().type ?? "string"}>{p().type ?? "string"}</td>
                    <td title={p().description ?? ""}>{p().description ?? ""}</td>
                    <td><button class="icon-btn" title="Remove property" onClick={() => remove(key)}><Minus size={12} /></button></td>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
      </div>
    </>
  );
}
