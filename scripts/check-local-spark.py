"""Check the Java sidecar against a temporary local Spark application."""

import json
import os
from pathlib import Path
import subprocess
import tempfile

from pyspark.sql import SparkSession


ROOT = Path(__file__).resolve().parents[1]
JAR = ROOT / "sidecar/build/libs/central-data-sidecar-all.jar"
JAVA = Path(os.environ["JAVA_HOME"]) / "bin/java"


def check(spark):
    context = spark.sparkContext
    params = {"baseUrl": context.uiWebUrl, "appId": context.applicationId}
    with subprocess.Popen([JAVA, "-jar", JAR], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
        def call(method, **extra):
            message = {"jsonrpc": "2.0", "id": 1, "method": method, "params": {**params, **extra}}
            print(json.dumps(message), file=child.stdin, flush=True)
            reply = json.loads(child.stdout.readline())
            if "error" in reply:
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


if __name__ == "__main__":
    os.environ["SPARK_LOCAL_IP"] = "127.0.0.1"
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
