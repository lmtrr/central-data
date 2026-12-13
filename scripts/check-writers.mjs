import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const jar = fileURLToPath(new URL("../sidecar/build/libs/central-data-sidecar-all.jar", import.meta.url));
const fixture = { url: "http://127.0.0.1:18581", noteId: "2CDTEST81", paragraphId: "test81" };
const initial = "%md\nfixture-81";
function client() {
  const child = spawn(`${process.env.JAVA_HOME}/bin/java`, ["-jar", jar], { timeout: 30000, stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function call(method, extra = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: `zeppelin.paragraph.${method}`, params: { ...fixture, ...extra } }) + "\n");
    const reply = JSON.parse((await lines.next()).value);
    assert.equal(reply.id, id);
    assert.ok(!reply.error, reply.error?.message);
    return reply.result;
  }
  return {
    read: async () => (await call("get")).text,
    write: text => call("update", { text, title: "" }),
    checked: (base, text) => call("update", { expected: { title: "", text: base }, title: "", text }),
    stop: () => child.stdin.end(),
  };
}

const a = client();
const b = client();
try {
  assert.deepEqual(await Promise.all([a.read(), b.read()]), [initial, initial]);
  const edits = [initial + " A", initial + " B"];
  await Promise.all([a.write(edits[0]), b.write(edits[1])]);
  const [first, second] = await Promise.all([a.read(), b.read()]);
  assert.equal(first, second);
  assert.ok(edits.includes(first));
  console.log("Both clients see one winning edit. The server accepted both submissions.");
  const latest = first + " checked";
  assert.equal((await a.checked(first, latest)).saved, true);
  const stale = await b.checked(first, first + " stale");
  assert.equal(stale.saved, false);
  assert.equal(stale.conflict.text, latest);
  assert.equal(await a.read(), latest);
  console.log("A checked save rejected the stale client and kept the newer copy.");
} finally {
  a.stop();
  b.stop();
}
