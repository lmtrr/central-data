import { formatBytes, formatDuration } from "../../format";

const WHOLE_NUMBER = /^\d+$/;
const NO_LIMIT = "No limit";
// The highest number of Kafka, which is its default for "never".
const MAX_LONG = "9223372036854775807";
const LIMITS_WITH_OFF_VALUE = new Set(["retention.ms", "retention.bytes"]);
const OFF_VALUE = "-1";

/** Tells the value of a time or size setting in units that a person reads, for example "7 d". */
export function settingMeaning(name: string, value: string | null): string | null {
  const number = value?.trim() ?? "";
  if (number === OFF_VALUE && LIMITS_WITH_OFF_VALUE.has(name)) return NO_LIMIT;
  if (!WHOLE_NUMBER.test(number)) return null;
  if (number === MAX_LONG) return NO_LIMIT;
  if (name.endsWith(".ms")) return formatDuration(Number(number));
  return name.endsWith(".bytes") ? formatBytes(Number(number)) : null;
}
