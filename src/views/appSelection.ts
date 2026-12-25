import { createEffect } from "solid-js";
import { reportInfo } from "../status";
import { clearAppSelection, pendingAppSelection } from "../viewRequests";
import type { Query } from "./spark/query";

/** Selects the application that another view or the search requested, when the list has it. */
export function followAppSelection<T>(options: {
  connId: () => string;
  query: Query<T>;
  applications: (data: T) => { id: string }[];
  service: string;
  select: (appId: string) => void;
}): void {
  createEffect(() => {
    const connId = options.connId();
    const want = pendingAppSelection(connId);
    if (!want || options.query.loading()) return;
    const data = options.query.data();
    clearAppSelection(connId);
    // The table shows the error of a list that did not load.
    if (!data) return;
    if (!options.applications(data).some((a) => a.id === want)) {
      reportInfo(`${options.service} does not list application ${want}.`);
      return;
    }
    options.select(want);
  });
}
