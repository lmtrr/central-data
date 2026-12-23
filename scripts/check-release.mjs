import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const contents = join(root, "src-tauri/target/release/bundle/macos/Central Data.app/Contents");
const config = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const info = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", join(contents, "Info.plist")], { encoding: "utf8" }));
assert.equal(info.CFBundleIdentifier, config.identifier);
assert.equal(info.CFBundleShortVersionString, config.version);
const targets = execFileSync("lipo", ["-archs", join(contents, "MacOS", info.CFBundleExecutable)], { encoding: "utf8" });
assert.ok(targets.trim().split(/\s+/).includes(process.arch === "x64" ? "x86_64" : process.arch), "Missing host architecture");
console.log("Bundle:", info.CFBundleIdentifier, config.version, targets.trim());
const runtime = join(contents, "Resources/sidecar");
const jar = "central-data-sidecar-all.jar";
async function checksum(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
const [built, packaged] = await Promise.all([
  checksum(join(root, "sidecar/build/libs", jar)), checksum(join(runtime, jar)),
]);
assert.equal(packaged, built, "The release contains a different sidecar JAR");
console.log("Sidecar SHA-256:", packaged);
const zeppelin = body => JSON.stringify({ status: "OK", message: "", body });
const note = (id, type, data) => zeppelin({
  id, name: "check", path: "/check", config: {}, info: {},
  paragraphs: [{ id: "p1", text: "%md check", status: "FINISHED", config: {}, settings: {}, results: { code: "SUCCESS", msg: [{ type, data }] } }],
});
const table = "id\tname\n" + "001\trow\n".repeat(100000) + "002\tlast";
const routes = new Map([
  ["/api/version", zeppelin({ version: "0.12.1" })],
  ["/api/notebook", zeppelin([{ id: "SMALL", path: "/check" }])],
  ["/api/notebook/SMALL", note("SMALL", "HTML", "<b>check</b>")],
  ["/api/notebook/LARGE", note("LARGE", "TABLE", table)],
  ["/api/v1/applications/test/jobs", JSON.stringify([{ jobId: 1, name: "count", status: "SUCCEEDED", stageIds: [1] }])],
  ["/api/v1/applications/test/stages/1/0/taskList?length=500", JSON.stringify([
    { taskId: 1, index: 0, attempt: 0, status: "SUCCESS", taskMetrics: { inputMetrics: { bytesRead: 88, recordsRead: 1 } } },
  ])],
  ["/ws/v1/cluster/metrics", JSON.stringify({ clusterMetrics: { appsRunning: 2 } })],
  ["/webhdfs/v1/test%20data?op=LISTSTATUS&user.name=local", JSON.stringify({
    FileStatuses: { FileStatus: [{ pathSuffix: "a.csv", type: "FILE", length: 18 }] },
  })],
]);
const server = createServer((req, res) => {
  const body = routes.get(req.url);
  res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
  res.end(body ?? "{}");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const folder = mkdtempSync(join(tmpdir(), "central-data-check-"));
const csv = join(folder, "page.csv");
try {
  writeFileSync(csv, "id,name\r\n" + '001,"one\r\ntwo"\r\n'.repeat(200) + "002,last");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const checks = [
    ["system.ping", {}, result => assert.match(result.javaVersion, /^21(?:\.|$)/)],
    ["file.preview", { path: csv, offset: 0, limit: 200 }, result => {
      assert.equal(result.rows.length, 200);
      assert.equal(result.hasMore, true);
    }],
    ["file.preview", { path: csv, offset: 200, limit: 200 }, result => {
      assert.deepEqual(result.rows, [["002", "last"]]);
      assert.equal(result.hasMore, false);
    }],
    ["zeppelin.version", { url: baseUrl }, result => assert.equal(result.version, "0.12.1")],
    ["zeppelin.notes", { url: baseUrl }, notes => assert.ok(notes.some(item => item.id === "SMALL"))],
    ["zeppelin.note.get", { url: baseUrl, noteId: "LARGE" }, note => {
      assert.equal(note.id, "LARGE");
      assert.ok(note.paragraphs[0].results.msg[0].data === table, "Large result changed in transit");
    }],
    ["zeppelin.note.get", { url: baseUrl, noteId: "SMALL" }, note => {
      assert.equal(note.paragraphs.length, 1);
      assert.equal(note.paragraphs[0].results.msg[0].type, "HTML");
    }],
    ["spark.jobs", { baseUrl, appId: "test" }, result => assert.equal(result[0].status, "SUCCEEDED")],
    ["spark.stage.tasks", { baseUrl, appId: "test", stageId: "1", stageAttemptId: "0" }, tasks => {
      assert.equal(tasks[0].taskMetrics.inputMetrics.bytesRead, 88);
      assert.equal(tasks[0].status, "SUCCESS");
    }],
    ["yarn.metrics", { baseUrl }, result => assert.equal(result.appsRunning, 2)],
    ["hdfs.list", { baseUrl, path: "/test data", hdfsUser: "local" }, result => assert.equal(result[0].path, "/test data/a.csv")],
    // The AWS and Azure libraries load their classes by name, so a missing Java module shows only here.
    ["s3.link", { region: "us-east-1", bucket: "check", key: "a.csv", username: "check", password: "check" },
      result => assert.match(JSON.stringify(result), /X-Amz-Signature=/)],
    ["azure.link", { container: "check", key: "a.csv", username: "check", password: "Y2hlY2s=" },
      result => assert.match(result.url, /^https:\/\/check\.blob\.core\.windows\.net\/check\/a\.csv\?.*sig=/)],
  ];
  for (const file of process.argv.slice(2)) {
    checks.push(["file.preview", { path: resolve(file) }, result => assert.ok(result.schema.length && Array.isArray(result.rows))]);
  }
  const child = spawn(join(runtime, "jre/bin/java"), ["-jar", join(runtime, jar)],
    { timeout: 30000, stdio: ["pipe", "pipe", "inherit"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const closed = once(child, "close");
  child.stdin.end(checks.map(([method, params], id) => JSON.stringify({ jsonrpc: "2.0", id, method, params })).join("\n") + "\n");
  const [code] = await closed;
  assert.equal(code, 0);
  const replies = new Map(output.trim().split("\n").map(line => {
    const reply = JSON.parse(line);
    return [reply.id, reply];
  }));
  checks.forEach(([method, , check], id) => {
    const reply = replies.get(id);
    assert.ok(reply && !reply.error, `${method}: ${reply?.error?.message ?? "No reply"}`);
    check(reply.result);
    console.log(`${method}: OK`);
  });
} finally {
  server.close();
  unlinkSync(csv);
  rmdirSync(folder);
}
