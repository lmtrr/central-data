"""Test a macOS bundle swap on private copies. Do not change the installed app."""

import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def swap(first, second):
    rename_swap = 2
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renamex_np(os.fsencode(first), os.fsencode(second), rename_swap):
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))


def check(copy, source):
    subprocess.run(["diff", "-qr", source, copy], check=True)
    runtime = copy / "Contents/Resources/sidecar"
    request = {"jsonrpc": "2.0", "id": 1, "method": "system.ping", "params": {}}
    reply = subprocess.check_output(
        [runtime / "jre/bin/java", "-jar", runtime / "central-data-sidecar-all.jar"],
        input=json.dumps(request) + "\n", text=True, timeout=30)
    print("Runtime:", json.loads(reply)["result"]["javaVersion"])


if __name__ == "__main__":
    previous, release = map(Path, sys.argv[1:])
    with tempfile.TemporaryDirectory() as folder:
        app = Path(folder) / "Central Data.app"
        stage = Path(folder) / "Candidate.app"
        subprocess.run(["ditto", previous, app], check=True)
        subprocess.run(["ditto", release, stage], check=True)
        swap(stage, app)
        check(app, release)
        swap(stage, app)
        check(app, previous)
        print("Upgrade and rollback match the source bundles.")
