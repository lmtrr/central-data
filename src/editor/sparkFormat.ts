import { formatDialect, spark, type DialectOptions } from "sql-formatter";

// The library also has words such as "type", "data" and "comment" in its list. As a name of a column they give the
// result its column names, so a change of their letters would change the result.
const KEYWORDS = new Set([
  "ALL", "AND", "ANY", "AS", "ASC", "BETWEEN", "BY", "CROSS", "DESC", "DISTINCT", "DIV", "ESCAPE", "EXCEPT", "EXISTS",
  "FALSE", "FOLLOWING", "FOR", "FULL", "GROUP", "IN", "INNER", "INTERSECT", "INTO", "IS", "LATERAL", "LEFT", "LIKE",
  "NATURAL", "NOT", "NULL", "ON", "OR", "ORDER", "OUTER", "OVER", "PRECEDING", "RIGHT", "RLIKE", "SELECT", "TABLE",
  "THEN", "TRUE", "UNBOUNDED", "USING",
]);

const PHRASES = ["CLUSTERED BY", "MERGE INTO", "NULLS FIRST", "NULLS LAST", "PARTITIONED BY", "STORED AS"];
// These clauses are rare, but the words are usual names of columns and functions. For example, a group by time gives "window".
const NAMES_NOT_CLAUSES = ["REFRESH", "RESET", "TRANSFORM", "WINDOW"];

const { tokenizerOptions, formatOptions } = spark;
const names = tokenizerOptions.reservedKeywords.filter((word) => !KEYWORDS.has(word));

const DIALECT: DialectOptions = {
  ...spark,
  tokenizerOptions: {
    ...tokenizerOptions,
    reservedKeywords: [...KEYWORDS],
    reservedClauses: tokenizerOptions.reservedClauses.filter((clause) => !NAMES_NOT_CLAUSES.includes(clause)),
    // The library keeps the letters of a function, and of a function name without parentheses.
    reservedFunctionNames: [...tokenizerOptions.reservedFunctionNames, ...names, ...NAMES_NOT_CLAUSES],
    reservedKeywordPhrases: [...tokenizerOptions.reservedKeywordPhrases ?? [], ...PHRASES],
    operators: [...tokenizerOptions.operators ?? [], "|>", "::", ":"],
  },
  formatOptions: { ...formatOptions, alwaysDenseOperators: ["::", ":"] },
};

export const formatSpark = (sql: string) => formatDialect(sql, { dialect: DIALECT, keywordCase: "upper" });
