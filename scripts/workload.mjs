import "../src/styles.css";
import { render } from "solid-js/web";
import { EditorView } from "@codemirror/view";
import ZeppelinView from "../src/views/zeppelin/ZeppelinView";
import ResultView from "../src/views/zeppelin/ResultView";

const root = document.getElementById("root");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise(resolve => {
  const timer = setTimeout(() => {
    throw new Error(`No frame (${document.visibilityState}, ${count(".pblock")} cards). Keep the benchmark window visible.`);
  }, 5000);
  requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
});
const count = selector => root.querySelectorAll(selector).length;
const p95 = values => Math.round(values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)]);

async function notebook() {
  const paragraphs = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i), text: `%python\nvalue_${i} = ${i}`, status: "FINISHED",
    results: { code: "SUCCESS", msg: [{ type: "TEXT", data: String(i) }] },
  }));
  window.__TAURI_INTERNALS__ = {
    invoke: async (_, args) => args?.method === "zeppelin.note.get" ? { id: "n", name: "Bench", paragraphs } : null,
    transformCallback: () => 1,
  };
  const start = performance.now();
  render(() => ZeppelinView({ conn: { id: "local", type: "zeppelin", authType: "none" }, noteId: "n", tabKey: "bench" }), root);
  while (!count(".cm-content")) await frame();
  const readyMs = Math.round(performance.now() - start);
  const view = EditorView.findFromDOM(root.querySelector(".cm-content"));
  const typing = [];
  for (let i = 0; i < 60; i++) {
    const t = performance.now();
    view.dispatch({ changes: { from: view.state.doc.length, insert: " " }, userEvent: "input.type" });
    typing.push(performance.now() - t);
    await frame();
  }
  const scroll = root.querySelector(".pg-scroll");
  const intervals = [];
  const passes = location.search === "?endurance" ? 10 : 1;
  const retained = [];
  for (let pass = 0; pass < passes; pass++) {
    for (let step = 0; step <= 200; step++) {
      const t = performance.now();
      const fraction = pass % 2 ? 1 - step / 200 : step / 200;
      scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) * fraction;
      await frame();
      intervals.push(performance.now() - t);
    }
    await wait(2000);
    retained.push([count(".pblock"), count(".cm-editor")]);
  }
  return { readyMs, transactionP95: p95(typing), frameP95: p95(intervals), cardsAndEditorsPerPass: retained };
}

async function results() {
  const data = "id\tvalue\n" + Array.from({ length: 100000 }, (_, i) => `${i}\trow_${i}`).join("\n");
  const start = performance.now();
  render(() => ResultView({ noteKey: "bench", paragraphId: "a", results: { msg: [{ type: "TABLE", data }] } }), root);
  await frame();
  const readyMs = Math.round(performance.now() - start);
  const t = performance.now();
  root.querySelector("th").click();
  await frame();
  const sortMs = Math.round(performance.now() - t);
  await wait(1500);
  return { readyMs, sortMs, rows: count("tbody tr") };
}

const metrics = await (location.search === "?results" ? results() : notebook());
window.webkit.messageHandlers.bench.postMessage(JSON.stringify(metrics));
