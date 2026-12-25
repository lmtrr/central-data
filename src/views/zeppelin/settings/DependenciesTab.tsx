import { For } from "solid-js";
import type { ZeppelinInterpreterSetting } from "../../../zeppelin/types";
import { EmptyTableRow } from "./fields";

interface Props {
  version: string;
  settings: ZeppelinInterpreterSetting[];
  openSetting: (id: string) => void;
}

/** The dependencies of all interpreter settings. */
export default function DependenciesTab(props: Props) {
  const rows = () => props.settings.flatMap((setting) => (setting.dependencies ?? []).map((dependency) => ({
    artifact: dependency.groupArtifactVersion,
    excludes: (dependency.exclusions ?? []).join(", "),
    from: setting.name,
    settingId: setting.id,
  })));
  return (
    <>
      <p class="zs-info">Server: Zeppelin {props.version}</p>
      <table class="zs-table">
        <thead><tr><th>Artifact</th><th>Exclusions</th><th>From</th></tr></thead>
        <tbody>
          <For each={rows()} fallback={<EmptyTableRow columns={3} text="No dependencies" />}>
            {(row) => (
              <tr>
                <td title={row.artifact}>{row.artifact}</td>
                <td title={row.excludes}>{row.excludes}</td>
                <td title={row.from}>
                  <a href="#" onClick={(e) => { e.preventDefault(); props.openSetting(row.settingId); }}>{row.from}</a>
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </>
  );
}
