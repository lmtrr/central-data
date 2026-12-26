import { createSignal } from "solid-js";
import type { Connection } from "../connections/types";
import { formatServerClock, formatTime } from "../format";
import { parseZeppelinDate } from "./serverDate";
import type { ZeppelinNoteJobs } from "./types";

const MS_PER_MINUTE = 60_000;
const UTC_JOB_DATE = / (UTC|GMT) \d{4}$/;

/** The offsets of the server from UTC in minutes. The keys are the times of parseZeppelinDate. */
type Offsets = ReadonlyMap<number, number>;
const [servers, setServers] = createSignal<ReadonlyMap<string, Offsets>>(new Map());

export const serverKey = (conn: Connection): string => `${conn.id} ${conn.url ?? ""}`;

export function learnOffsets(server: string, dates: Record<string, number>): void {
  const known: Offsets = servers().get(server) ?? new Map();
  const added = Object.entries(dates).flatMap(([date, offset]): [number, number][] => {
    const clock = parseZeppelinDate(date);
    return clock === null || known.get(clock) === offset ? [] : [[clock, offset]];
  });
  if (added.length) setServers(new Map(servers()).set(server, new Map([...known, ...added])));
}

/** The jobs of a note have a zone name. Only the names of UTC have one meaning. */
export function learnFromJobs(server: string, jobs: ZeppelinNoteJobs): void {
  const dates = jobs.paragraphs.flatMap(({ started, finished }) => [started, finished])
    .filter((date): date is string => !!date && UTC_JOB_DATE.test(date));
  learnOffsets(server, Object.fromEntries(dates.map(date => [date, 0])));
}

/** A server with daylight saving time has two offsets, so the nearest known time gives the offset of an unknown time. */
function offsetAt(known: Offsets, clock: number): number {
  const exact = known.get(clock);
  if (exact !== undefined) return exact;
  const nearest = [...known.keys()].reduce((best, time) => (Math.abs(time - clock) < Math.abs(best - clock) ? time : best));
  return known.get(nearest)!;
}

/** The text and the hint for a time of parseZeppelinDate. */
export function serverTime(server: string | undefined, clock: number): { text: string; hint: string } {
  const known = server === undefined ? undefined : servers().get(server);
  if (!known) return { text: formatServerClock(clock), hint: "The clock of the Zeppelin server shows this time." };
  const date = new Date(clock);
  const asUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds());
  return {
    text: formatTime(asUtc - offsetAt(known, clock) * MS_PER_MINUTE),
    hint: `The clock of the Zeppelin server shows ${formatServerClock(clock)}.`,
  };
}
