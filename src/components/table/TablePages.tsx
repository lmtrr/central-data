import { Show, type JSX } from "solid-js";
import { counted } from "../../format";

/** The page controls below a long result. The children are the other actions of the result. */
export default function TablePages(props: {
  rowCount: number; page: number; pages: number; loading?: boolean; onPage: (page: number) => void; children?: JSX.Element;
}) {
  function goTo(input: HTMLInputElement) {
    const value = input.valueAsNumber;
    if (Number.isInteger(value) && value >= 1 && value <= props.pages) props.onPage(value - 1);
    input.value = String(props.page + 1);
  }
  return (
    <div class="result-paging">
      <span>{props.loading ? "Preparing rows…" : counted(props.rowCount, "row")}</span>
      <Show when={props.pages > 1}>
        <button disabled={props.page === 0} onClick={() => props.onPage(props.page - 1)}>Previous</button>
        <span>Page</span>
        <input class="result-page" aria-label="Go to page" type="number" min="1" max={props.pages} value={props.page + 1}
          onChange={(e) => goTo(e.currentTarget)} />
        <span>of {props.pages.toLocaleString()}</span>
        <button disabled={props.page + 1 >= props.pages} onClick={() => props.onPage(props.page + 1)}>Next</button>
      </Show>
      {props.children}
    </div>
  );
}
