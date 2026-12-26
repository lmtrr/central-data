

const ZEP_MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// The sidecar writes "2026-12-23T14:03:54". Saved data can have "Dec 23, 2026, 2:03:54 PM". "Wed Dec 23 14:03:54 ICT 2026" is in the jobs of a note.
const ISO_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:Z|[+-]\d{2}:?\d{2})?$/;
const NOTE_DATE = /^(?<month>\w+)\s+(?<day>\d{1,2}),\s*(?<year>\d{4}),?\s*(?<hour>\d{1,2}):(?<minute>\d{2}):(?<second>\d{2})\s*(?<half>AM|PM)/i;
const JOB_DATE = /^\w{3} (?<month>\w{3}) (?<day>\d{1,2}) (?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2}) \S+ (?<year>\d{4})$/;

/** All formats give the clock of the server. Some formats have no time zone, so this ignores the zone. */
export function parseZeppelinDate(value: string | null | undefined): number | null {
  const text = value?.trim() ?? "";
  const parts = (ISO_DATE.exec(text) ?? NOTE_DATE.exec(text) ?? JOB_DATE.exec(text))?.groups;
  if (!parts) return null;
  const month = ZEP_MONTHS[parts.month.slice(0, 3).toLowerCase()] ?? Number(parts.month) - 1;
  if (Number.isNaN(month)) return null;
  const half = parts.half?.toUpperCase();
  const hour = half ? (Number(parts.hour) % 12) + (half === "PM" ? 12 : 0) : Number(parts.hour);
  return new Date(Number(parts.year), month, Number(parts.day), hour, Number(parts.minute), Number(parts.second)).getTime();
}
