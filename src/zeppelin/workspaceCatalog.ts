import type { SqlCatalog } from "./sqlCatalog";
import type { WorkspaceTable } from "./tableMetadata";
import type { SparkWorkspace } from "./workspace";

const idOf = (path: string) => path.toLowerCase();
const namesOf = (table: WorkspaceTable) => table.fields.map(field => field.name);
const idsOf = (names: Iterable<string>) => new Set([...names].map(idOf));

/** Adds the tables of the workspace to the tables from the results of the note. `made` has the names that the code makes. */
export function workspaceCatalog(
  found: SqlCatalog, workspace: Pick<SparkWorkspace, "tables" | "shared" | "listed">, made: string[],
): SqlCatalog {
  const listed = workspace.listed();
  const tables = workspace.tables();
  const current = idsOf(tables.map(table => table.path));
  const isListed = (name: string) => name.includes(".") && listed.has(idOf(name.slice(0, name.lastIndexOf("."))));
  // The list of a namespace is complete, so a table that is not in it does not exist now.
  const isGone = (name: string) => found.relations.has(name) && isListed(name) && !current.has(idOf(name));
  const relations = new Set([...found.relations].filter(name => !isGone(name)));
  const columns = new Map([...found.columns].filter(([name]) => !isGone(name)));

  for (const table of tables) {
    relations.add(table.path);
    if (table.fields.length || !columns.has(table.path)) columns.set(table.path, namesOf(table));
  }
  const known = idsOf(columns.keys());
  for (const table of workspace.shared().filter(({ path }) => !known.has(idOf(path)) && !isListed(path))) {
    relations.add(table.path);
    columns.set(table.path, namesOf(table));
  }
  const described = idsOf(columns.keys());
  for (const name of made.filter(name => !described.has(idOf(name)))) columns.set(name, []);
  return { ...found, columns, relations };
}
