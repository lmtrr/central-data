import { Match, Show, Switch } from "solid-js";
import DetailHeader from "../../components/DetailHeader";
import Tabs from "../../components/Tabs";
import type { Connection } from "../../connections/types";
import { appStatus, counted, statusLabel, type SparkApplication } from "../../format";
import type { TabCounts } from "./appPrefetch";
import type { TabCount } from "./common";
import { DETAIL_TABS, type DetailTab, type DetailTabs } from "./detailTabs";
import InsightsPane from "./InsightsPane";
import ConsolePane from "./ConsolePane";
import EnvironmentPane from "./EnvironmentPane";
import ExecutorsPane from "./ExecutorsPane";
import InfoPane from "./InfoPane";
import JobsPane from "./JobsPane";
import SqlPane from "./SqlPane";
import StagesPane from "./StagesPane";
import StoragePane from "./StoragePane";

const COUNT_NOUNS: Partial<Record<DetailTab, [one: string, more: string]>> = {
  Jobs: ["job", "jobs"], Stages: ["stage", "stages"], Executors: ["executor", "executors"], SQL: ["SQL query", "SQL queries"],
};

interface Props {
  conn: () => Connection;
  app: SparkApplication;
  /** The applications to compare with. */
  applications: SparkApplication[];
  isUnlisted: boolean;
  tabs: DetailTabs;
  counts: TabCounts;
  onCounts: (update: TabCounts) => void;
}

function CountBadge(props: { tab: DetailTab; count: TabCount }) {
  const description = () => counted(props.count.total, ...(COUNT_NOUNS[props.tab] ?? ["item", "items"]));
  return (
    <span class="subtab-count" aria-label={description()} title={description()}>
      <Show when={props.count.running > 0} fallback={props.count.total}>
        <i class="dot running" />
        {`${props.count.running} / ${props.count.total}`}
      </Show>
    </span>
  );
}

function OpenPane(props: Props) {
  const isOpen = (tab: DetailTab) => props.tabs.tab() === tab;
  return (
    <Switch>
      <Match when={isOpen("Console")}><ConsolePane conn={props.conn} app={props.app} executor={props.tabs.logExecutor} /></Match>
      <Match when={isOpen("Info")}><InfoPane conn={props.conn} app={props.app} /></Match>
      <Match when={isOpen("Insights")}>
        <InsightsPane conn={props.conn} app={props.app} onStageClick={props.tabs.openStage} onLogOpen={props.tabs.openLog} />
      </Match>
      <Match when={isOpen("Jobs")}>
        <JobsPane
          conn={props.conn}
          app={props.app}
          jumpTo={props.tabs.job}
          onJumped={() => props.tabs.setJob(null)}
          onStageClick={props.tabs.openStage}
          onCounts={props.onCounts}
        />
      </Match>
      <Match when={isOpen("Stages")}>
        <StagesPane
          conn={props.conn}
          app={props.app}
          jumpTo={props.tabs.stage}
          jumpAttempt={props.tabs.stageAttempt}
          onJumped={() => props.tabs.setStage(null)}
          onLogOpen={props.tabs.openLog}
          onCounts={props.onCounts}
        />
      </Match>
      <Match when={isOpen("Executors")}>
        <ExecutorsPane conn={props.conn} app={props.app} onLogOpen={props.tabs.openLog} onCounts={props.onCounts} />
      </Match>
      <Match when={isOpen("Environment")}>
        <EnvironmentPane conn={props.conn} app={props.app} applications={props.applications} />
      </Match>
      <Match when={isOpen("Storage")}><StoragePane conn={props.conn} app={props.app} /></Match>
      <Match when={isOpen("SQL")}>
        <SqlPane conn={props.conn} app={props.app} onJobClick={props.tabs.openJob} onCounts={props.onCounts} />
      </Match>
    </Switch>
  );
}

/** The header, the tabs and the open tab of one application. */
export default function AppDetail(props: Props) {
  return (
    <div class="pane">
      <DetailHeader
        name={props.app.name}
        id={props.app.id}
        note={props.isUnlisted ? `${statusLabel(appStatus(props.app))}, not in the list` : undefined}
      />
      <Tabs tabs={DETAIL_TABS} active={props.tabs.tab()} onSelect={props.tabs.setTab} badge={(tab) => (
        <Show when={props.counts[tab]}>{(count) => <CountBadge tab={tab} count={count()} />}</Show>
      )} />
      <Show when={props.app.id} keyed>
        {(_appId) => <OpenPane {...props} />}
      </Show>
    </div>
  );
}
