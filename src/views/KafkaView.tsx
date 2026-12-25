import { createSignal, Show } from "solid-js";
import { useMonitorActions } from "../components/MonitorActions";
import Tabs from "../components/Tabs";
import type { Connection } from "../connections/types";
import { state } from "../store";
import { onAppSelection } from "../viewRequests";
import { createServerSignal } from "./serverSignal";
import { queryClient } from "./spark/query";
import GroupsTab from "./kafka/GroupsTab";
import SchemasTab from "./kafka/SchemasTab";
import TopicsTab from "./kafka/TopicsTab";
import type { MessagePlace } from "./kafka/types";

type ViewTab = "Topics" | "Consumer groups" | "Schemas";

export default function KafkaView(props: { conn: Connection; tabKey: string }) {
  const conn = () => props.conn;
  const [tab, setTab] = createSignal<ViewTab>("Topics");
  const tabs = (): ViewTab[] =>
    ["Topics", "Consumer groups", ...(conn().kafka?.schemaRegistryUrl ? ["Schemas" as const] : [])];
  // The user can remove the registry while its tab is open.
  const active = () => (tabs().includes(tab()) ? tab() : "Topics");
  // A second try doubles the time until the user sees that a broker is down.
  queryClient.setQueryDefaults([props.conn.id], { retry: false });

  useMonitorActions(props.tabKey, () => conn().id);

  const [selectedGroup, setSelectedGroup] = createServerSignal<string | null>(conn, null);
  // The groups tab mounts again with an empty filter, so its filter cannot hide the group.
  function openGroup(groupId: string) {
    setSelectedGroup(groupId);
    setTab("Consumer groups");
  }

  const [selectedSubject, setSelectedSubject] = createServerSignal<string | null>(conn, null);
  const [topicFilter, setTopicFilter] = createSignal("");
  const [selectedTopic, setSelectedTopic] = createServerSignal<string | null>(conn, null);
  const [wantedPlace, setWantedPlace] = createServerSignal<MessagePlace | null>(conn, null);
  function selectTopic(name: string | null) {
    setWantedPlace(null);
    setSelectedTopic(name);
  }
  function showTopic(name: string) {
    setTab("Topics");
    setTopicFilter("");
    selectTopic(name);
  }
  function showMessagesFrom(place: MessagePlace) {
    showTopic(place.topic);
    setWantedPlace(place);
  }
  onAppSelection(props.conn.id, showTopic);

  return (
    <div class="editor">
      <Tabs tabs={tabs()} active={active()} onSelect={setTab} />
      {/* The topics stay in the DOM, so the loaded messages and the filters are not lost. */}
      <div class="pane" style={{ display: active() === "Topics" ? undefined : "none" }}>
        <TopicsTab
          conn={conn}
          open={active() === "Topics"}
          visible={state.activeTab === props.tabKey && active() === "Topics"}
          filter={topicFilter()}
          onFilter={setTopicFilter}
          selected={selectedTopic()}
          onSelect={selectTopic}
          wantedPlace={wantedPlace()}
          onPlaceShown={() => setWantedPlace(null)}
          onShowTopic={showTopic}
          onOpenGroup={openGroup}
        />
      </div>
      <Show when={active() === "Consumer groups"}><GroupsTab conn={conn} selected={selectedGroup()} onSelect={setSelectedGroup}
        onShowTopic={showTopic} onShowMessages={showMessagesFrom} /></Show>
      <Show when={active() === "Schemas"}><SchemasTab conn={conn} selected={selectedSubject()} onSelect={setSelectedSubject} /></Show>
    </div>
  );
}
