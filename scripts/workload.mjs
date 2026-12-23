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
  if (location.search === "?idle") {
    const navigationMs = Math.round(performance.now());
    await wait(5000);
    window.webkit.messageHandlers.bench.postMessage("Pass idle: sample WebContent CPU for 15 seconds");
    await wait(15000);
    return { navigationMs, readyMs, visibility: document.visibilityState, editors: count(".cm-editor") };
  }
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
  const passes = location.search === "?endurance" ? window.endurancePasses : 1;
  const retained = [];
  const detached = [];
  let removed = 0;
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.removedNodes) {
      if (node.classList?.contains("pblock")) {
        detached.push(new WeakRef(node));
        removed++;
      }
    }
  });
  if (passes > 1) observer.observe(root.querySelector(".pblocks"), { childList: true, subtree: true });
  for (let pass = 0; pass < passes; pass++) {
    for (let step = 0; step <= 200; step++) {
      const t = performance.now();
      const fraction = pass % 2 ? 1 - step / 200 : step / 200;
      scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) * fraction;
      await frame();
      intervals.push(performance.now() - t);
    }
    await wait(2000);
    const cards = count(".pblock");
    const editors = count(".cm-editor");
    const mountLimit = 24;
    if (!editors || editors > cards || cards > mountLimit) {
      throw new Error(`Pass ${pass + 1}: ${cards} cards, ${editors} editors outside the viewport budget`);
    }
    retained.push([cards, editors]);
    if (passes > 1) {
      const alive = detached.filter(ref => ref.deref());
      window.webkit.messageHandlers.bench.postMessage(`Pass ${pass + 1}: ${alive.length}/${removed} removed cards not yet collected.`);
      detached.length = 0;
      for (const ref of alive) detached.push(ref);
    }
  }
  observer.disconnect();
  return { readyMs, transactionP95: p95(typing), frameP95: p95(intervals), passes,
    maxCards: Math.max(...retained.map(pair => pair[0])), maxEditors: Math.max(...retained.map(pair => pair[1])) };
}

async function results() {
  async function ready() {
    if (count("tbody tr")) return;
    await new Promise(resolve => {
      const changes = new MutationObserver(() => {
        if (!count("tbody tr")) return;
        changes.disconnect();
        resolve();
      });
      changes.observe(root, { childList: true, subtree: true });
    });
  }
  const length = location.search === "?million" ? 1000000 : 100000;
  const data = "id\tvalue\n" + Array.from({ length }, (_, i) => `${i}\trow_${i}`).join("\n");
  const start = performance.now();
  render(() => ResultView({ noteKey: "bench", paragraphId: "a", results: { msg: [{ type: "TABLE", data }] } }), root);
  await ready();
  const readyMs = Math.round(performance.now() - start);
  const samples = [];
  const intervals = [];
  const view = new EditorView({ doc: "orders.select('id')", parent: root });
  let previous = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    intervals.push(now - previous);
    previous = now;
    view.dispatch({ changes: { from: view.state.doc.length, insert: " " }, userEvent: "input.type" });
    samples.push(performance.now() - now);
  }, 16);
  const t = performance.now();
  root.querySelector("th").click();
  await ready();
  const sortMs = Math.round(performance.now() - t);
  clearInterval(timer);
  view.destroy();
  const page = root.querySelector(".result-page");
  page.value = page.max;
  page.dispatchEvent(new Event("change", { bubbles: true }));
  if (root.querySelector("tbody tr:last-child td").textContent !== String(length - 1)) throw new Error("Missing last row");
  const filter = root.querySelector('[aria-label="Filter results"]');
  const beforeFilter = performance.now();
  filter.value = `row_${length - 2}`;
  filter.dispatchEvent(new Event("input", { bubbles: true }));
  await ready();
  const filterMs = Math.round(performance.now() - beforeFilter);
  if (count("tbody tr") !== 1 || root.querySelector("td").textContent !== String(length - 2)) throw new Error("Wrong filtered row");
  const filterRuns = [filterMs];
  for (let i = 3; i <= 11; i++) {
    const start = performance.now();
    filter.value = `row_${length - i}`;
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    await ready();
    filterRuns.push(Math.round(performance.now() - start));
    if (count("tbody tr") !== 1 || root.querySelector("td").textContent !== String(length - i)) throw new Error("Stale filter response");
  }
  filter.value = "";
  filter.dispatchEvent(new Event("input", { bubbles: true }));
  await ready();
  if (count("tbody tr") !== 100 || root.querySelector("td").textContent !== "0") throw new Error("Grid did not reset");
  await wait(1500);
  const typing = samples.length ? { transactionP95: p95(samples), intervalP95: p95(intervals) } : {};
  return { length, visibility: document.visibilityState, domReadyMs: readyMs, sortMs, filterRuns, samples: samples.length, ...typing };
}

const metrics = await (["?results", "?million"].includes(location.search) ? results() : notebook());
window.webkit.messageHandlers.bench.postMessage(JSON.stringify(metrics));
