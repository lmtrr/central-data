import { For } from "solid-js";

const PROVIDERS = ["Databricks", "EMR", "Dataproc", "Glue"];

export default function CloudView() {
  return (
    <div class="view">
      <h2>Cloud</h2>
      <ul>
        <For each={PROVIDERS}>
          {(name) => <li>{name}: Not implemented yet</li>}
        </For>
      </ul>
    </div>
  );
}
