

export interface TsvTable {
  headers: string[];
  rows: string[][];
}

export function parseTsv(data: string): TsvTable {
  const table: TsvTable = { headers: [], rows: [] };
  // Do not keep a second array of all lines while building the rows.
  let start = 0;
  while (start < data.length) {
    const newline = data.indexOf("\n", start);
    const end = newline < 0 ? data.length : newline - Number(data[newline - 1] === "\r");
    const cells = data.slice(start, end).split("\t");
    if (start === 0) table.headers = cells;
    else table.rows.push(cells);
    if (newline < 0) break;
    start = newline + 1;
  }
  return table;
}
