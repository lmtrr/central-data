import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const [port, noteId] = process.argv.slice(2);
assert.match(port ?? "", /^\d+$/, "Supply a loopback port");
assert.match(noteId ?? "", /^[\w-]+$/, "Supply a test notebook ID");
const params = { url: `http://127.0.0.1:${port}`, noteId };
const jar = fileURLToPath(new URL("../sidecar/build/libs/central-data-sidecar-all.jar", import.meta.url));
const child = spawn(`${process.env.JAVA_HOME}/bin/java`, ["-jar", jar], { timeout: 60000, stdio: ["pipe", "pipe", "inherit"] });
const exit = once(child, "close");
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let id = 0;
let received;
async function read() {
  const line = await lines.next();
  assert.ok(!line.done, "Sidecar closed before the test finished");
  const message = JSON.parse(line.value);
  if (message.method === "zeppelin.live.event" && message.params.op === "NOTE") received = message.params;
  return message;
}
async function call(method, args = params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: args }) + "\n");
  for (;;) {
    const message = await read();
    if (message.id !== id) continue;
    assert.ok(!message.error, `${method} failed`);
    return message.result;
  }
}

try {
  const note = await call("zeppelin.note.get");
  assert.equal(note.id, noteId);
  const sessions = 10;
  for (let pass = 0; pass < sessions; pass++) {
    received = undefined;
    const { sessionId } = await call("zeppelin.live.open");
    assert.ok(sessionId);
    while (received?.sessionId !== sessionId) await read();
    assert.equal(received.data.note.id, noteId);
    assert.deepEqual(received.data.note.paragraphs.map(p => p.id), note.paragraphs.map(p => p.id));
    await call("zeppelin.live.close", { sessionId });
  }
  console.log(`REST and ${sessions} live sessions agree on ${note.paragraphs.length} paragraphs.`);
} finally {
  child.stdin.end();
  const [code] = await exit;
  assert.equal(code, 0);
}
