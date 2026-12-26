import { codeOf } from "./directive";
import type { ResultInterpreter } from "./interpreters";
import { parseZeppelinDate } from "./serverDate";
import { parseTsv } from "./tsv";
import type { ZeppelinParagraph } from "./types";

type Field = { name: string; type: string; partition: boolean };
export type WorkspaceTable = { path: string; fields: Field[] };

const identifier = /^[\w$]+$/;
export const qualified = /^[\w$]+(?:\.[\w$]+){1,2}$/;
const SHOW_TABLES = /^show\s+tables(?:\s+(?:in|from)\s+([\w$]+(?:\.[\w$]+)?))?\s*;?$/i;
const DESCRIBE_TABLE = /^desc(?:ribe)?(?:\s+table)?\s+([\w$.]+)\s*;?$/i;
const LIST_HEADER = /^(namespace|database),tablename,istemporary$/;
const DESCRIBE_HEADER = /^col_name,data_type(?:,comment)?$/;

/** Gives 0 for an unknown time. */
export function time(value?: string | null) {
  return parseZeppelinDate(value) ?? (value ? Date.parse(value) || 0 : 0);
}

type Change = { namespace?: string; apply: (tables: Map<string, WorkspaceTable>) => void };

function listedTables(rows: string[][], shown: string | undefined): Map<string, string> {
  const paths = rows
    .filter(([, name, temporary]) => temporary?.toLowerCase() === "false" && identifier.test(name))
    .map(([database, name]) => `${shown || database}.${name}`)
    .filter(path => qualified.test(path));
  return new Map(paths.map(path => [path.toLowerCase(), path]));
}

/** The list of one namespace is complete, so it also shows which tables do not exist now. */
function listChange(rows: string[][], shown: string | undefined): Change {
  const names = listedTables(rows, shown);
  const namespace = shown?.toLowerCase();
  const isGone = (id: string) => id.slice(0, id.lastIndexOf(".")) === namespace && !names.has(id);
  return { namespace, apply(tables) {
    [...tables.keys()].filter(isGone).forEach(id => { tables.delete(id); });
    for (const [id, path] of names) if (!tables.has(id)) tables.set(id, { path, fields: [] });
  } };
}

function describedFields(rows: string[][]): Field[] {
  const fields = new Map<string, Field>();
  let partition = false;
  for (const [name, type] of rows) {
    if (name === "# Partition Information") { partition = true; continue; }
    if (name.startsWith("# col_name")) continue;
    if (!name || name.startsWith("#")) break;
    if (type && identifier.test(name)) fields.set(name, { name, type, partition });
  }
  return [...fields.values()];
}

function describeChange(rows: string[][], path: string): Change {
  const fields = describedFields(rows);
  return { apply(tables) { tables.set(path.toLowerCase(), { path, fields }); } };
}

/** Gives the change of the known tables when the cell lists tables or describes a table. */
function metadataChange(cell: ZeppelinParagraph): Change | null {
  const sql = codeOf(cell.text).replace(/`([\w$]+)`/g, "$1");
  const show = SHOW_TABLES.exec(sql);
  const described = DESCRIBE_TABLE.exec(sql)?.[1];
  const data = show || described ? cell.results?.msg?.find(m => m.type === "TABLE")?.data : undefined;
  if (!data) return null;
  const { headers, rows } = parseTsv(data);
  const header = headers.map(h => h.toLowerCase()).join(",");
  if (show) return LIST_HEADER.test(header) ? listChange(rows, show[1]) : null;
  return described && qualified.test(described) && DESCRIBE_HEADER.test(header) ? describeChange(rows, described) : null;
}

/** Gives the changes in the order of the runs. */
export function metadata(cells: ZeppelinParagraph[], interpreter: ResultInterpreter): Change[] {
  return cells
    .filter(cell => cell.status === "FINISHED" && cell.results?.code !== "ERROR" && interpreter(cell) === "spark.sql")
    .sort((a, b) => time(a.dateFinished) - time(b.dateFinished))
    .flatMap(cell => metadataChange(cell) ?? []);
}
