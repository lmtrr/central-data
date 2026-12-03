import { createSignal, For, JSX, Show } from "solid-js";
import { callSidecar } from "../sidecar";
import ResultsTable from "./ResultsTable";

export interface Field {
  key: string;
  label: string;
  placeholder?: string;
  value?: string;
}

export default function QueryView(props: {
  title: string;
  method: string;
  fields: Field[];
  schema?: (result: unknown) => { name: string }[] | undefined;
  extraParams?: () => Record<string, string>;
  children?: JSX.Element;
}) {
  const [values, setValues] = createSignal<Record<string, string>>(
    Object.fromEntries(props.fields.map((f) => [f.key, f.value ?? ""])),
  );
  const [result, setResult] = createSignal<unknown>(null);
  const [schema, setSchema] = createSignal<{ name: string }[] | undefined>(undefined);
  const [error, setError] = createSignal("");
  const [running, setRunning] = createSignal(false);

  async function run(event: Event) {
    event.preventDefault();
    setError("");
    setRunning(true);
    try {
      const params: Record<string, unknown> = {
        ...Object.fromEntries(
          Object.entries(values()).filter(([, v]) => v !== ""),
        ),
        ...Object.fromEntries(
          Object.entries(props.extraParams?.() ?? {}).filter(([, v]) => v !== ""),
        ),
      };
      const limit = Number(params.limit);
      if ("limit" in params) params.limit = Number.isNaN(limit) ? params.limit : limit;
      const data = await callSidecar<unknown>(props.method, params);
      setResult(data);
      setSchema(props.schema?.(data));
    } catch (e) {
      setResult(null);
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div class="view">
      <h2>{props.title}</h2>
      <form class="query" onSubmit={run}>
        <For each={props.fields}>
          {(field) => (
            <label>
              {field.label}
              <input
                value={values()[field.key]}
                placeholder={field.placeholder}
                onInput={(e) =>
                  setValues((v) => ({ ...v, [field.key]: e.currentTarget.value }))
                }
              />
            </label>
          )}
        </For>
        {props.children}
        <button class="run" type="submit" disabled={running()}>
          {running() ? "Running…" : "Run"}
        </button>
      </form>
      <Show when={error()}>
        <div class="error">{error()}</div>
      </Show>
      <Show when={result() !== null}>
        <ResultsTable data={result()} schema={schema()} />
      </Show>
    </div>
  );
}
