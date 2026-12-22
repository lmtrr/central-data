const TABLE_NAME = /\.(parquet|orc|avro|csv|csv\.gz)$/i;
const GZIP_NAME = /\.gz$/i;

export const isTableName = (name: string) => TABLE_NAME.test(name);
export const isGzipName = (name: string) => GZIP_NAME.test(name);
