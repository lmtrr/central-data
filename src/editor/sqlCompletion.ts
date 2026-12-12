import { schemaCompletionSource } from "@codemirror/lang-sql";
import type { Extension } from "@codemirror/state";
import { SparkSQL } from "./sparkSql";

export function sqlTables(tables: string[], columns: Map<string, string[]>, functions: string[] = []): Extension {
  const schema = Object.fromEntries(columns);
  for (const name of tables) schema[name] ??= [];
  const options = functions.map(label => ({ label, type: "function" }));
  return SparkSQL.language.data.of({ autocomplete: schemaCompletionSource({ dialect: SparkSQL, schema, tables: options }) });
}
