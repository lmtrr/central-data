"""Measure local language server startup and document symbol requests."""

import json
import os
from pathlib import Path
import signal
import statistics
import subprocess
import sys
import tempfile
import time


def send(server, **fields):
    body = json.dumps({"jsonrpc": "2.0", **fields}).encode()
    server.stdin.write(f"Content-Length: {len(body)}\r\n\r\n".encode() + body)
    server.stdin.flush()


def request(server, request_id, method, params):
    send(server, id=request_id, method=method, params=params)
    while True:
        headers = {}
        while (line := server.stdout.readline()) != b"\r\n":
            if not line:
                raise RuntimeError("Language server stopped")
            key, value = line.decode().split(":", 1)
            headers[key.lower()] = value.strip()
        message = json.loads(server.stdout.read(int(headers["content-length"])))
        if "method" in message:
            if "id" in message:
                send(server, id=message["id"], result=None)
            continue
        if message.get("id") == request_id:
            if "error" in message:
                raise RuntimeError(message["error"])
            return message.get("result")


def measure(root, language, command):
    scala = language == "scala"
    path = root / ("Test.scala" if scala else "test.py")
    count = int(os.environ.get("LSP_DECLARATIONS", "1"))
    if not 1 <= count <= 10000:
        raise ValueError("Use 1 to 10000 declarations")
    names = ["Orders"] + [f"Orders{i}" for i in range(1, count)]
    text = "".join(f"object {name} {{ val total = 1 }}\n" if scala else
                   f"class {name}:\n    total = 1\n" for name in names)
    path.write_text(text)
    start = time.monotonic()
    server = subprocess.Popen(command, cwd=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        request(server, 1, "initialize", {"rootUri": root.as_uri(), "processId": os.getpid(), "capabilities": {}})
        init = time.monotonic() - start
        send(server, method="initialized", params={})
        doc = {"uri": path.as_uri()}
        send(server, method="textDocument/didOpen", params={"textDocument": {
            **doc, "text": text, "version": 1, "languageId": language,
        }})
        samples = []
        for i in range(11):
            start = time.monotonic()
            symbols = request(server, i + 2, "textDocument/documentSymbol", {"textDocument": doc})
            samples.append((time.monotonic() - start) * 1000)
            if not set(names).issubset(item["name"] for item in symbols or []):
                raise RuntimeError("Missing one or more definitions")
        print(f"{language}, {count} declarations: initialize {init * 1000:.1f} ms, first {samples[0]:.1f} ms, "
              f"warm median {statistics.median(samples[1:]):.2f} ms")
        request(server, 20, "shutdown", None)
        send(server, method="exit", params={})
        server.wait(timeout=10)
    finally:
        if server.poll() is None:
            server.kill()
            server.wait()


if __name__ == "__main__":
    signal.signal(signal.SIGALRM, lambda *_: sys.exit("Language server timed out"))
    signal.alarm(90)
    with tempfile.TemporaryDirectory() as folder:
        measure(Path(folder).resolve(), sys.argv[1], sys.argv[2:])
