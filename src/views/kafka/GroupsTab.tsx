import { createMemo, createSignal, Show } from "solid-js";
import DataTable from "../../components/DataTable";
import FilterInput from "../../components/FilterInput";
import SplitPane from "../../components/SplitPane";
import { connExtras } from "../../connections/params";
import type { Connection } from "../../connections/types";
import { confirmDialog } from "../../dialogs";
import { callSidecar } from "../../sidecar";
import { reportError, reportSuccess, runTask } from "../../status";
import { serverAddress } from "../serverSignal";
import { queryClient, sparkQuery } from "../spark/query";
import GroupDetail from "./GroupDetail";
import { GROUP_COLUMNS, MissingGroupsNote, sortedGroups } from "./groupList";
import { connectionParams } from "./params";
import type { KafkaGroupPage, MessagePlace } from "./types";

interface GroupsTabProps {
  conn: () => Connection;
  selected: string | null;
  onSelect: (groupId: string | null) => void;
  onShowTopic: (topic: string) => void;
  onShowMessages: (place: MessagePlace) => void;
}

export default function GroupsTab(props: GroupsTabProps) {
  const [filter, setFilter] = createSignal("");
  const groups = sparkQuery<KafkaGroupPage>(props.conn, "kafka.groups", () => connectionParams(props.conn()));
  const rows = createMemo(() => sortedGroups(groups.data()));
  const members = (groupId: string) => groups.data()?.groups.find((g) => g.groupId === groupId)?.members;

  async function deleteGroup(groupId: string) {
    const conn = props.conn();
    const address = serverAddress(conn);
    const server = connectionParams(conn);
    const params = { ...connExtras(conn), groupId };
    const confirmed = await confirmDialog({
      title: `Delete the group "${groupId}"?`,
      message: "Kafka deletes the committed offsets of the group. " +
        "Consumers with this group ID then start from their default position. You cannot undo this.",
      confirmLabel: "Delete group",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await runTask(`Deleting the group ${groupId}…`, () => callSidecar("kafka.group.delete", params, conn.id));
      reportSuccess(`Deleted the group ${groupId}`);
      // An edit of the connection can select a group with the same name on other servers.
      if (props.selected === groupId && serverAddress(props.conn()) === address) props.onSelect(null);
      // A new group with the same name must not show the offsets of the old one.
      queryClient.removeQueries({ queryKey: [conn.id, "kafka.group", { ...server, groupId }] });
    } catch (e) {
      reportError(e);
    }
    for (const method of ["kafka.group", "kafka.groups"]) {
      void queryClient.invalidateQueries({ queryKey: [conn.id, method] });
    }
  }

  return (
    <>
      <div class="toolbar">
        <FilterInput placeholder="Filter groups" value={filter()} onChange={setFilter} />
      </div>
      <MissingGroupsNote page={groups.data()} />
      <SplitPane
        direction="horizontal"
        persistKey={`kafka-groups:${props.conn().id}`}
        defaultRatio={0.4}
        first={
          <DataTable
            tableKey={`kafka-groups:${props.conn().id}`}
            data={rows()}
            columns={GROUP_COLUMNS}
            rowKey={(g) => g.groupId}
            loading={groups.loading()}
            error={groups.error()}
            onRetry={groups.reload}
            emptyText="No consumer groups"
            filter={filter()}
            selectedKey={props.selected}
            onSelect={(g) => props.onSelect(g.groupId)}
            rowMenu={(g) => [{ label: "Delete Group…", danger: true, onClick: () => void deleteGroup(g.groupId) }]}
          />
        }
        second={
          <Show when={props.selected} keyed fallback={<div class="nothing">Select a consumer group to see its lag</div>}>
            {(groupId) => (
              <GroupDetail conn={props.conn} groupId={groupId} members={members(groupId)}
                onDelete={() => void deleteGroup(groupId)} onShowTopic={props.onShowTopic}
                onShowMessages={props.onShowMessages} />
            )}
          </Show>
        }
      />
    </>
  );
}
