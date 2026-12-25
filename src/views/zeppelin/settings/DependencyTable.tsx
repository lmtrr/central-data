import { Index } from "solid-js";
import Minus from "lucide-solid/icons/minus";
import Plus from "lucide-solid/icons/plus";
import type { ZeppelinDependency } from "../../../zeppelin/types";
import { CommaListInput, EmptyTableRow } from "./fields";

export default function DependencyTable(props: { dependencies: ZeppelinDependency[]; onChange: (dependencies: ZeppelinDependency[]) => void }) {
  const all = () => props.dependencies;
  const set = (i: number, patch: Partial<ZeppelinDependency>) =>
    props.onChange(all().map((d, j) => (j === i ? { ...d, ...patch } : d)));

  return (
    <>
      <div class="zs-subhead">Dependencies
        <button class="icon-btn" title="Add dependency" onClick={() => props.onChange([...all(), { groupArtifactVersion: "", exclusions: [] }])}><Plus size={12} /></button>
      </div>
      <div class="zs-deps-wrap">
        <table class="zs-table">
          <colgroup><col /><col /><col class="c-act" /></colgroup>
          <thead><tr><th>Artifact</th><th>Exclusions</th><th /></tr></thead>
          <tbody>
            <Index each={all()} fallback={<EmptyTableRow columns={3} text="No dependencies" />}>
              {(d, i) => (
                <tr>
                  <td>
                    <input aria-label="Artifact" placeholder="group:artifact:version" value={d().groupArtifactVersion}
                      onInput={(e) => set(i, { groupArtifactVersion: e.currentTarget.value })} />
                  </td>
                  <td>
                    <CommaListInput label="Exclusions" values={d().exclusions ?? []}
                      onChange={(exclusions) => set(i, { exclusions })} />
                  </td>
                  <td><button class="icon-btn" title="Remove dependency" onClick={() => props.onChange(all().filter((_, j) => j !== i))}><Minus size={12} /></button></td>
                </tr>
              )}
            </Index>
          </tbody>
        </table>
      </div>
    </>
  );
}
