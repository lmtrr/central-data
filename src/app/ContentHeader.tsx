import { Show } from "solid-js";
import SettingsIcon from "lucide-solid/icons/settings";
import { breadcrumbTrail, headerActions } from "../breadcrumb";
import BreadcrumbTrail from "../components/BreadcrumbTrail";
import TypeIcon from "../components/TypeIcon";
import { shortAddress } from "../connections/address";
import { CONNECTION_TYPE_LABELS, type Connection } from "../connections/types";
import { state } from "../store";
import { tabConnection } from "./tabInfo";

export default function ContentHeader() {
  const activeTab = () => state.tabs.find((t) => t.key === state.activeTab);
  const activeConn = () => {
    const tab = activeTab();
    return tab && tabConnection(tab);
  };
  const showsService = () => activeTab()?.kind === "connection" && breadcrumbTrail().length === 0;
  const serverAddress = (conn: Connection) => {
    const address = shortAddress(conn);
    // The trail of an object store starts with the bucket, which is also its address.
    return address === breadcrumbTrail()[0]?.label ? "" : address;
  };

  return (
    <Show when={activeTab()}>
      <div class="content-header">
        <div class="breadcrumb">
          <Show when={activeConn()} fallback={
            <Show when={activeTab()}>
              {(t) => (
                <span class="crumb">
                  {t().kind === "settings" ? <SettingsIcon size={14} /> : <TypeIcon type={t().connectionType} />} {t().title}
                </span>
              )}
            </Show>
          }>
            {(c) => (
              <>
                <span class="crumb"><TypeIcon type={c().type} /> {c().name}</span>
                <Show when={showsService()}><span class="crumb-service">{CONNECTION_TYPE_LABELS[c().type]}</span></Show>
                <Show when={serverAddress(c())}>{(address) => <span class="crumb-address" title={address()}>{address()}</span>}</Show>
              </>
            )}
          </Show>
          <BreadcrumbTrail />
        </div>
        <div class="content-actions">{headerActions()}</div>
      </div>
    </Show>
  );
}
