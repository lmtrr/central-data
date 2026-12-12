import type { ZeppelinResults } from "./types";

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
