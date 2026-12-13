import { quote } from "./catalog";

export const formats = ["JSON objects", "Python list", "Markdown", "Spark SQL INSERT"] as const;
export type Format = typeof formats[number];

function uniqueKeys(headers: string[]) {
  const reserved = new Set(headers);
  const counts = new Map<string, number>();
  return headers.map(header => {
    let n = (counts.get(header) ?? 0) + 1;
    while (n > 1 && reserved.has(`${header}_${n}`)) n++;
    counts.set(header, n);
    return n === 1 ? header : `${header}_${n}`;
  });
}

function literal(value: string) {
  // Spark can substitute variables before it reads string literals.
  if (!/['\\$\x00-\x1f]/.test(value)) return `'${value}'`;
  const hex = Array.from(new TextEncoder().encode(value), b => b.toString(16).padStart(2, "0")).join("");
  return `decode(unhex('${hex}'), 'UTF-8')`;
}

function markdown(row: string[]) {
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\|`*_[\]~]/g, "\\$&").replace(/\r\n?|\n/g, "<br>");
  return `| ${row.map(escape).join(" | ")} |`;
}

export function selectionExport(format: Format, headers: string[], rows: string[][]) {
  if (format === "Python list") return JSON.stringify(rows, null, 2);
  if (format === "JSON objects") {
    const keys = uniqueKeys(headers);
    return JSON.stringify(rows.map(row => Object.fromEntries(keys.map((key, i) => [key, row[i]]))), null, 2);
  }
  if (format === "Markdown") return [headers, headers.map(() => "---"), ...rows].map(markdown).join("\n");
  if (new Set(headers.map(h => h.toLowerCase())).size !== headers.length ||
      headers.some(h => !h.trim() || /[\r\n]|\$\{/.test(h))) {
    throw new Error("Spark INSERT needs distinct, nonempty column names without line breaks or variable references.");
  }
  const values = rows.map(row => `(${row.map(literal).join(", ")})`);
  return `INSERT INTO \`target_table\` (${headers.map(quote).join(", ")}) VALUES\n${values.join(",\n")};`;
}
