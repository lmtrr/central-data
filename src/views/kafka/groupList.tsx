import { Show } from "solid-js";
import type { Col } from "../../components/DataTable";
import type { StatusTone } from "../../format";
import { sortByName } from "../../sortOrder";
import type { KafkaGroup, KafkaGroupPage } from "./types";

const GROUP_TONES: Record<string, StatusTone> = {
  Stable: "success",
  PreparingRebalance: "running",
  CompletingRebalance: "running",
  Assigning: "running",
  Reconciling: "running",
  Dead: "error",
};
export const groupTone = (state: string | null): StatusTone => GROUP_TONES[state ?? ""] ?? "neutral";

export const GROUP_COLUMNS: Col<KafkaGroup>[] = [
  { id: "groupId", header: "Group", accessor: (g) => g.groupId, width: 180, flexible: true },
  { id: "lag", header: "Lag", kind: "count", accessor: (g) => g.lag, width: 80 },
  { id: "state", header: "State", kind: "status", accessor: (g) => g.state, tone: (g) => groupTone(g.state), width: 170 },
  { id: "members", header: "Members", kind: "number", accessor: (g) => g.members, width: 90 },
];

export function MissingGroupsNote(props: { page: KafkaGroupPage | null }) {
  return (
    <Show when={props.page?.complete === false}>
      <div class="console-note">Some consumer groups are missing. At least one broker did not answer.</div>
    </Show>
  );
}

export const sortedGroups = (page: KafkaGroupPage | null | undefined) => sortByName(page?.groups ?? [], (g) => g.groupId);

