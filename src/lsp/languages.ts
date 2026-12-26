import { languageFor } from "../zeppelin/languages";
import type { NotebookLanguage } from "./notebookProxy";

export type ServerKind = "python" | "scala";

export const SERVER_KINDS: readonly ServerKind[] = ["python", "scala"];
export const DEFAULT_SPARK_VERSION = "4.3.0";

const SCALA_BY_SPARK_MAJOR: Record<string, string> = { "3": "2.12.20", "4": "2.13.16" };
const DEFAULT_SCALA_VERSION = "2.13.16";
const FIRST_SPARK_WITH_CLIENT_PACKAGE = 4;

export function serverKindFor(interpreter: string | null | undefined): ServerKind | null {
  const language = languageFor(interpreter);
  return language === "python" || language === "scala" ? language : null;
}

const sparkMajor = (sparkVersion: string) => sparkVersion.split(".")[0];

/** The Python packages that give the PySpark types. The client package of Spark 4 has no JVM files and is small. */
export function pythonPackages(sparkVersion: string): string[] {
  const hasClientPackage = Number(sparkMajor(sparkVersion)) >= FIRST_SPARK_WITH_CLIENT_PACKAGE;
  return [`${hasClientPackage ? "pyspark-client" : "pyspark"}==${sparkVersion}`];
}

// The names that the Zeppelin Spark interpreters give to each paragraph.
const PYTHON_PRELUDE = `from pyspark.sql import SparkSession, SQLContext
class _ZeppelinContext:
    def show(self, obj, **kwargs) -> None: ...
    def input(self, name: str, defaultValue: object = "") -> str: ...
    def textbox(self, name: str, defaultValue: object = "") -> str: ...
    def select(self, name: str, options: list, defaultValue: object = "") -> str: ...
    def checkbox(self, name: str, options: list, defaultChecked: list = []) -> list: ...
    def put(self, name: str, value: object) -> None: ...
    def get(self, name: str) -> object: ...
    def angularBind(self, name: str, value: object) -> None: ...
spark = SparkSession.builder.getOrCreate()
sc = spark.sparkContext
sqlContext = SQLContext(sc)
z = _ZeppelinContext()`;

function scalaPrelude(sparkVersion: string): string {
  const scalaVersion = SCALA_BY_SPARK_MAJOR[sparkMajor(sparkVersion)] ?? DEFAULT_SCALA_VERSION;
  return `//> using scala ${scalaVersion}
//> using dep org.apache.spark::spark-sql:${sparkVersion}
//> using dep org.apache.spark::spark-mllib:${sparkVersion}
import org.apache.spark.SparkContext
import org.apache.spark.sql.{DataFrame, Dataset, Row, SQLContext, SparkSession}
import org.apache.spark.sql.functions._
object z {
  def show(obj: Any, maxResult: Int = 1000): Unit = ()
  def input(name: String, defaultValue: Any = ""): Any = defaultValue
  def textbox(name: String, defaultValue: Any = ""): Any = defaultValue
  def select(name: String, options: Seq[(Any, String)]): Any = null
  def put(name: String, value: Any): Unit = ()
  def get(name: String): Any = null
}
val spark: SparkSession = SparkSession.builder().getOrCreate()
val sc: SparkContext = spark.sparkContext
val sqlContext: SQLContext = spark.sqlContext
import spark.implicits._
import spark.sql`;
}

export interface LanguageOptions {
  sparkVersion: string;
  pythonPath?: string | null;
  saveDocument?: (fileName: string, text: string) => Promise<unknown>;
}

export function notebookLanguage(kind: ServerKind, options: LanguageOptions): NotebookLanguage {
  if (kind === "python") {
    const settings: Record<string, unknown> = {
      python: { pythonPath: options.pythonPath },
      // A paragraph often ends with an expression that shows a value.
      basedpyright: { analysis: { typeCheckingMode: "basic", diagnosticSeverityOverrides: { reportUnusedExpression: "none" } } },
    };
    return {
      languageId: "python", fileExtension: "py", prelude: PYTHON_PRELUDE,
      settings: (section) => (section ? settings[section] : undefined),
    };
  }
  return {
    languageId: "scala", fileExtension: "sc", prelude: scalaPrelude(options.sparkVersion),
    settings: () => undefined,
    // The Scala REPL of Zeppelin lets a later paragraph define a name again. A script file does not.
    hidesDiagnostic: (message) => message.includes("is already defined"),
    saveDocument: options.saveDocument,
  };
}
