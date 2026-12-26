import { codeOf } from "./directive";
import { languageFor } from "./languages";
import { type ResultInterpreter, writtenInterpreter } from "./interpreters";
import type { ZeppelinParagraph } from "./types";

const VIEW_PATTERNS = [
  /\.create(?:OrReplace)?(?:Global)?TempView\(\s*["']([\w.]+)["']/g,
  /\.(?:registerTempTable|saveAsTable)\(\s*["']([\w.]+)["']/g,
  /\bcreate\s+(?:or\s+replace\s+)?(?:global\s+)?(?:(?:temp(?:orary)?|external)\s+)?(?:view|table)\s+(?:if\s+not\s+exists\s+)?([\w.`]+)/gi,
];

/** The views and the tables that the paragraphs of a note make. */
export function tablesMadeIn(texts: string[]): string[] {
  const matches = texts.flatMap(text => VIEW_PATTERNS.flatMap(pattern => [...text.matchAll(pattern)]));
  const names = matches.map(match => match[1].replaceAll("`", ""));
  return [...new Set(names)].sort();
}

// A projection or a join can give a column a different name or a different source.
const SINGLE_TABLE = /^select\s+\*\s+from\s+`?([\w.]+)`?(?:\s+limit\s+\d+)?\s*;?$/i;

export function resultColumns(paragraphs: ZeppelinParagraph[]): Map<string, string[]> {
  const columns = new Map<string, string[]>();
  for (const paragraph of paragraphs) {
    const table = SINGLE_TABLE.exec(codeOf(paragraph.text))?.[1];
    if (!table || paragraph.status !== "FINISHED") continue;
    const data = paragraph.results?.msg?.find(msg => msg.type === "TABLE")?.data;
    if (!data) continue;
    const header = data.split("\n", 1)[0].trim();
    if (header) columns.set(table, header.split("\t"));
  }
  return columns;
}

const OBJECT_NAME = /^[\w$]+(?:\.[\w$]+)*$/;
const SHOW = /^show\s+(catalogs|databases|schemas|tables|views|functions)(?:\s+(?:in|from)\s+([\w$.]+))?$/i;
const DESCRIBE = /^(?:desc(?:ribe)?(?:\s+table)?|show\s+columns\s+(?:in|from))\s+([\w$.]+)$/i;

interface MetadataAnswer { fields: string[]; rows: string[][] }

/** Reads the answer of a metadata query. DESCRIBE writes the metadata of the partitions after the columns. */
function metadataAnswer(p: ZeppelinParagraph): MetadataAnswer | null {
  const data = p.results?.msg?.find(msg => msg.type === "TABLE")?.data;
  if (!data) return null;
  const [header, ...lines] = data.trimEnd().split(/\r?\n/);
  const end = lines.findIndex(line => line.startsWith("#"));
  const rows = (end < 0 ? lines : lines.slice(0, end)).map(line => line.split("\t"));
  return { fields: header.toLowerCase().split("\t"), rows };
}

const firstNames = ({ rows }: MetadataAnswer) => rows.map(row => row[0].trim()).filter(name => OBJECT_NAME.test(name));

/** Gives the full names of the listed objects. A temporary view is in no database. */
function listedObjects({ fields, rows }: MetadataAnswer, database: string | undefined): string[] {
  const nameField = Math.max(0, fields.findIndex(field => field === "tablename" || field === "viewname"));
  const temporaryField = fields.indexOf("istemporary");
  const fullName = (row: string[]) => {
    const name = row[nameField]?.trim();
    if (!name || row[temporaryField]?.toLowerCase() === "true") return name;
    const owner = database ?? (nameField > 0 ? row[0].trim() : "");
    return owner ? `${owner}.${name}` : name;
  };
  return rows.map(fullName).filter(name => name && OBJECT_NAME.test(name));
}

export interface SqlCatalog {
  /** The columns of each name. The list is empty when the app does not know them. */
  columns: Map<string, string[]>;
  functions: string[];
  relations: Set<string>;
}

/** Reuse metadata the user has already requested. Never run SQL to populate a menu. */
export function sqlCatalog(paragraphs: ZeppelinParagraph[], interpreter: ResultInterpreter = writtenInterpreter): SqlCatalog {
  const sql = paragraphs.filter(p => p.status === "FINISHED" &&
    languageFor(interpreter(p)) === "sql");
  const columns = resultColumns(sql);
  const relations = new Set(columns.keys());
  const functions = new Set<string>();

  function addDescribed(table: string, names: string[]) {
    if (!names.length) return;
    columns.set(table, [...new Set(names)]);
    relations.add(table);
  }

  function addListed(type: string, names: string[]) {
    for (const name of names) if (!columns.has(name)) columns.set(name, []);
    if (type === "tables" || type === "views") names.forEach(name => { relations.add(name); });
  }

  for (const p of sql) {
    const query = codeOf(p.text).replace(/;$/, "").trimEnd()
      .replace(/`([\w$]+)`/g, "$1");
    const [, listed, database] = SHOW.exec(query) ?? [];
    const described = DESCRIBE.exec(query)?.[1];
    const answer = listed || described ? metadataAnswer(p) : null;
    if (!answer) continue;
    const type = listed?.toLowerCase();
    if (described) addDescribed(described, firstNames(answer));
    else if (type === "functions") firstNames(answer).forEach(name => { functions.add(name); });
    else addListed(type, listedObjects(answer, database));
  }
  return { columns, functions: [...functions], relations };
}
