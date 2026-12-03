import { For, Show } from "solid-js";

function toRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value as Record<string, unknown>[];
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 1 && Array.isArray(entries[0][1])) {
      return toRows(entries[0][1]);
    }
    return [value as Record<string, unknown>];
  }
  return [];
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export default function ResultsTable(props: { data: unknown; schema?: { name: string }[] }) {
  const rows = () => toRows(props.data);
  const columns = () => {
    if (props.schema?.length) return props.schema.map((s) => s.name);
    const keys = new Set<string>();
    rows().forEach((row) => Object.keys(row ?? {}).forEach((k) => keys.add(k)));
    return [...keys];
  };
  const values = () =>
    Array.isArray(props.data) && props.schema?.length
      ? (props.data as unknown[][])
      : null;

  return (
    <Show when={columns().length > 0} fallback={<pre>{JSON.stringify(props.data, null, 2)}</pre>}>
      <table class="results">
        <thead>
          <tr>
            <For each={columns()}>{(col) => <th>{col}</th>}</For>
          </tr>
        </thead>
        <tbody>
          <Show
            when={values()}
            fallback={
              <For each={rows()}>
                {(row) => (
                  <tr>
                    <For each={columns()}>{(col) => <td>{cell(row?.[col])}</td>}</For>
                  </tr>
                )}
              </For>
            }
          >
            <For each={values()!}>
              {(row) => (
                <tr>
                  <For each={row}>{(v) => <td>{cell(v)}</td>}</For>
                </tr>
              )}
            </For>
          </Show>
        </tbody>
      </table>
    </Show>
  );
}
