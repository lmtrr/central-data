import type { ZeppelinResults } from "./types";

function sqlLine(text: string, source: string) {
  const sql = /Error happens in sql: ?([\s\S]*?)\n[^\n]*?\bline (\d+)[ ,]+pos \d+/i.exec(text);
  if (!sql) return;
  const query = sql[1].trim();
  const offset = source.indexOf(query);
  if (!query || offset < 0 || offset !== source.lastIndexOf(query)) return;
  // Zeppelin can pad a later statement with newlines from earlier statements.
  const padding = sql[1].slice(0, sql[1].indexOf(query)).split("\n").length - 1;
  const relative = Number(sql[2]) - padding - 1;
  if (relative < 0 || relative >= query.split("\n").length) return;
  return source.slice(0, offset).split("\n").length + relative;
}

export function failureLine(results: ZeppelinResults | null | undefined, source: string) {
  if (results?.code !== "ERROR") return;
  const text = results.msg?.filter(m => !m.type || m.type === "TEXT").map(m => m.data).join("\n") ?? "";
  const python = /^Fail to execute line (\d+): (.+)$/m.exec(text);
  const number = python ? Number(python[1]) : sqlLine(text, source);
  if (!number) return;
  const lines = source.split("\n");
  if (number < 1 || number > lines.length) return;
  if (python && lines[number - 1].trim() !== python[2].trim()) return;
  const from = lines.slice(0, number - 1).reduce((n, line) => n + line.length + 1, 0);
  return { number, from, to: from + lines[number - 1].length };
}

export function failureDetails(results: ZeppelinResults | null | undefined) {
  if (results?.code !== "ERROR") return null;
  const text = (results.msg ?? []).filter(m => !m.type || m.type === "TEXT")
    .map(m => m.data ?? "").join("\n").replace(/\x1b\[[\d;]*m/g, "");
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const cause = lines.findLast(line => /^Caused by:\s*\S/.test(line))?.replace(/^Caused by:\s*/, "")
    ?? lines.findLast(line => /^(?:[\w.]+(?:Error|Exception)|\[[A-Z_]+\])[:\s]/.test(line))
    ?? lines[0];
  if (!cause) return null;
  const apps = new Set(text.match(/\b(?:application_\d+_\d+|app-\d+-\d+)\b/g));
  const job = /\bjob\s+(\d+)\b/i.exec(text)?.[1];
  const stage = /\bstage\s+(\d+)(?:\.(\d+))?\b/i.exec(text);
  return {
    cause, job, stage: stage?.[1], attempt: stage?.[2] ?? "0",
    application: apps.size === 1 ? [...apps][0] : undefined,
  };
}

export function historyLinks(base: string, details: NonNullable<ReturnType<typeof failureDetails>>) {
  if (!details.application || !/^https?:\/\//i.test(base)) return [];
  const root = `${base.replace(/\/+$/, "")}/history/${details.application}/`;
  const links = [{ label: details.application, url: root }];
  if (details.job) links.push({ label: `Job ${details.job}`, url: `${root}jobs/job/?id=${details.job}` });
  if (details.stage) links.push({
    label: `Stage ${details.stage}.${details.attempt}`,
    url: `${root}stages/stage/?id=${details.stage}&attempt=${details.attempt}`,
  });
  return links;
}
