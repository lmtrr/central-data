import { parseTsv } from "./helpers";
import { writtenInterpreter, type ResultInterpreter } from "./interpreters";
import type { ZeppelinParagraph } from "./types";

export const quote = (name: string) => "`" + name.replaceAll("`", "``") + "`";

export function planChecks(plan: string) {
  const checks = [
    [/\bCartesianProduct\b/i, "Cartesian product: check the join condition."],
    [/\bBroadcastNestedLoopJoin\b/i, "Nested loop join: check input sizes and join keys."],
    [/\bSinglePartition\b/i, "Single partition: check for a serial stage."],
    [/\b(?:Exchange|ShuffleExchange)\b/i, "Exchange: check shuffle volume in Spark activity."],
    [/\bSortMergeJoin\b/i, "Sort merge join: check key skew and spill."],
  ] as const;
  return checks.filter(([pattern]) => pattern.test(plan)).map(([, message]) => message);
}

const normalize = (sql: string) => sql.trim().replace(/;$/, "").trimEnd()
  .replace(/`([\w$]+)`/g, "$1").replace(/\s+/g, " ").toLowerCase();

export function catalogResults(cells: ZeppelinParagraph[], interpreter: ResultInterpreter = writtenInterpreter) {
  const results = new Map<string, ReturnType<typeof parseTsv>>();
  for (const cell of cells) {
    if (cell.status !== "FINISHED" || cell.results?.code === "ERROR") continue;
    if (interpreter(cell) !== "spark.sql") continue;
    const sql = (cell.text ?? "").replace(/^\s*%[\w.-]+\s+/, "").trim();
    if (!/^(show|describe|desc|explain formatted select \* from)\s/i.test(sql)) continue;
    const data = cell.results?.msg?.find(msg => msg.type === "TABLE")?.data;
    if (data) results.set(normalize(sql), parseTsv(data));
  }
  return (sql: string) => results.get(normalize(sql));
}

export function catalogTables(data: ReturnType<typeof parseTsv> | undefined, namespace: string) {
  if (!data) return [];
  const headers = data.headers.map(h => h.toLowerCase());
  const name = headers.indexOf("tablename");
  const temp = headers.indexOf("istemporary");
  const db = headers.findIndex(key => key === "namespace" || key === "database");
  return data.rows.filter(row => row[name]).flatMap(row => {
    const temporary = row[temp]?.toLowerCase() === "true";
    const prefix = namespace || row[db]?.split(".").map(quote).join(".");
    if (!temporary && !prefix) return [];
    const path = temporary ? quote(row[name]) : `${prefix}.${quote(row[name])}`;
    return { path, label: row[name] + (temporary ? " (temporary)" : "") };
  });
}
