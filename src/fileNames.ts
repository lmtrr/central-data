const TEXT_TABLE_NAME = /\.(csv|tsv|json|jsonl|ndjson)(\.gz)?$/i;
const BINARY_TABLE_NAME = /\.(parquet|orc|avro)$/i;
const JSON_NAME = /\.json(\.gz)?$/i;
const GZIP_NAME = /\.gz$/i;

/** The app can show the file as text and as a table. */
export const isTextTableName = (name: string) => TEXT_TABLE_NAME.test(name);
export const isTableName = (name: string) => isTextTableName(name) || BINARY_TABLE_NAME.test(name);
// A .json file is frequently a configuration and not a list of rows.
export const opensAsTable = (name: string) => isTableName(name) && !JSON_NAME.test(name);
export const isGzipName = (name: string) => GZIP_NAME.test(name);
