"""Check the Java sidecar against a temporary local Spark application."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

from pyspark.sql import SparkSession


ROOT = Path(__file__).resolve().parents[1]
JAR = ROOT / "sidecar/build/libs/central-data-sidecar-all.jar"
JAVA = Path(os.environ["JAVA_HOME"]) / "bin/java"


def delayed_partition(rows):
    time.sleep(3)
    yield sum(rows)


def check_recovery(context, call):
    with ThreadPoolExecutor(max_workers=1) as pool:
        active = pool.submit(context.parallelize(range(10), 2).mapPartitions(delayed_partition).sum)
        deadline = time.monotonic() + 15
        while not (running := [job["id"] for job in call("spark.jobs") if job["status"] == "RUNNING"]):
            if active.done() or time.monotonic() > deadline:
                raise RuntimeError("Did not observe an active job")
            time.sleep(0.1)
        # A bound socket without a listener rejects this poll without stopping Spark.
        with socket.socket() as offline:
            offline.bind(("127.0.0.1", 0))
            try:
                call("spark.jobs", baseUrl=f"http://127.0.0.1:{offline.getsockname()[1]}")
            except ConnectionError:
                pass
            else:
                raise RuntimeError("The offline poll unexpectedly succeeded")
        assert active.result(timeout=30) == 45
        completed = {job["id"] for job in call("spark.jobs") if job["status"] == "SUCCEEDED"}
        assert set(running).issubset(completed)
        print("Recovered after a refused status request during a local job.")


def check(spark):
    context = spark.sparkContext
    params = {"baseUrl": context.uiWebUrl, "appId": context.applicationId}
    with subprocess.Popen([JAVA, "-jar", JAR], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
        def call(method, **extra):
            message = {"jsonrpc": "2.0", "id": 1, "method": method, "params": {**params, **extra}}
            print(json.dumps(message), file=child.stdin, flush=True)
            reply = json.loads(child.stdout.readline())
            if "error" in reply:
                if "baseUrl" in extra and reply["error"]["message"].startswith("Cannot reach 127.0.0.1:"):
                    raise ConnectionError(reply["error"]["message"])
                raise RuntimeError(reply["error"]["message"])
            return reply["result"]

        assert spark.range(10000, numPartitions=8).count() == 10000
        jobs = call("spark.jobs")
        assert any(job["status"] == "SUCCEEDED" for job in jobs)
        stages = call("spark.stages")
        stage = max(stages, key=lambda s: s["numCompleteTasks"])
        tasks = call("spark.stage.tasks", stageId=str(stage["id"]), stageAttemptId=str(stage["attemptId"]))
        assert len(tasks) == 8 and all(task["status"] == "SUCCESS" for task in tasks)
        print(f"Spark {spark.version}: {len(jobs)} jobs, {len(stages)} stages, {len(tasks)} successful tasks")
        check_recovery(context, call)


if __name__ == "__main__":
    os.environ["SPARK_LOCAL_IP"] = "127.0.0.1"
    os.environ["PYSPARK_PYTHON"] = sys.executable
    with tempfile.TemporaryDirectory() as folder:
        os.chdir(folder)
        session = (SparkSession.builder.master("local[2]").appName("Central Data smoke test")
                   .config("spark.driver.host", "127.0.0.1")
                   .config("spark.driver.bindAddress", "127.0.0.1")
                   .config("spark.ui.port", "0")
                   .config("spark.ui.showConsoleProgress", "false").getOrCreate())
        try:
            check(session)
        finally:
            session.stop()
