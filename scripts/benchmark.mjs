import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "vite";

function processes() {
  const lines = execFileSync("ps", ["-axo", "pid,rss,comm"], { encoding: "utf8" }).split("\n");
  return lines.filter(line => line.includes("WebContent")).map(line => line.trim().split(/\s+/, 2).map(Number));
}

const mode = ["results", "million", "endurance", "idle"].includes(process.argv[2]) ? process.argv[2] : "notebook";
const passes = Number(process.argv[3] ?? 10);
if (!Number.isSafeInteger(passes) || passes < 1 || passes > 2000) throw new Error("Use 1 to 2000 passes");
const server = await createServer({ server: { host: "127.0.0.1", port: 14752, strictPort: true }, plugins: [{
  name: "local-benchmark",
  configureServer(vite) {
    vite.middlewares.use("/benchmark.html", (_, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(`<div id="root" style="display:flex;height:100vh"></div>
        <script>
          window.endurancePasses = ${passes};
          const fail = message => window.webkit.messageHandlers.bench.postMessage("Error: " + message);
          window.onerror = (message, file, line) => fail(message + " " + file + ":" + line);
          window.onunhandledrejection = event => fail(event.reason);
          setTimeout(() => { if (!document.querySelector(".cm-content, tbody")) fail(document.body.innerText.slice(0, 250)); }, 8000);
        </script>
        <script type="module" src="/scripts/workload.mjs"></script>`);
    });
  },
}] });
await server.listen();
try {
  const existing = new Set(processes().map(([pid]) => pid));
  const timeout = mode === "endurance" ? 30 + passes * 12 : 90;
  const child = spawn("swift", ["scripts/benchmark.swift", `http://127.0.0.1:14752/benchmark.html?${mode}`, String(timeout)], { stdio: ["ignore", "pipe", "inherit"] });
  let peak = 0;
  let last = 0;
  let tracked;
  const idle = [];
  let samplingIdle = false;
  child.stdout.on("data", chunk => {
    const text = chunk.toString().trim();
    if (text.startsWith("Pass idle")) samplingIdle = true;
    console.log(text, text.startsWith("Pass ") && last ? `RSS ${Math.round(last / 1024)} MiB` : "");
  });
  const sampler = setInterval(() => {
    const fresh = processes().filter(([pid]) => !existing.has(pid));
    if (!tracked && fresh.length === 1) tracked = fresh[0][0];
    last = fresh.find(([pid]) => pid === tracked)?.[1] ?? 0;
    if (samplingIdle && last) {
      const usage = Number(execFileSync("ps", ["-p", String(tracked), "-o", "%cpu="], { encoding: "utf8" }).trim());
      if (Number.isFinite(usage)) idle.push(usage);
    }
    peak = Math.max(peak, last);
  }, 500);
  const [status] = await once(child, "exit");
  clearInterval(sampler);
  if (idle.length) console.log("WebContent idle CPU samples:", idle.length, "median %:", idle.sort((a,b) => a-b)[Math.floor(idle.length / 2)]);
  if (peak) console.log("New WebContent process peak sampled RSS (MiB):", Math.round(peak / 1024));
  else console.log("WebContent process could not be isolated. No RSS measurement.");
  process.exitCode = status ?? 1;
} finally { await server.close(); }
