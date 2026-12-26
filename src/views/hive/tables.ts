import type { Connection } from "../../connections/types";
import { type DdlTable, quoted } from "./tableDdl";

export interface HiveColumn { name: string; type: string | null; comment: string | null }

export interface HiveTable extends DdlTable {
  owner: string | null;
  createdAt: number | null;
  viewText: string | null;
}

export interface Named { name: string }
export type TableName = Pick<HiveTable, "database" | "name">;
const SAMPLE_ROWS = 100;

// AWS Glue has the same methods and results as the Hive metastore.
export const method = (conn: () => Connection, name: string) => `${conn().type}.${name}`;
export const toRow = (name: string): Named => ({ name });
export const isView = (table: HiveTable) => table.type?.includes("VIEW") ?? false;
export const fullName = (table: TableName) => `${table.database}.${table.name}`;
export const sampleQuery = (table: TableName, condition?: string) =>
  `SELECT * FROM ${quoted(table.database)}.${quoted(table.name)}${condition ? ` WHERE ${condition}` : ""} LIMIT ${SAMPLE_ROWS}`;

/** The error of one list, or null when the banner of the view shows the same error. */
export const ownError = (error: string | null, serverError: string | null) => (error === serverError ? null : error);
