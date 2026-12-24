const LOGS_UNAVAILABLE = "-32010: ";
const TRANSFER_STOPPED = "-32011: ";
const PROTOCOL_CODE = /^-32\d{3}: /;

/** Keeps the codes that the app looks for after the call. */
export function withoutProtocolCode(reason: string): string {
  const isNeeded = [LOGS_UNAVAILABLE, TRANSFER_STOPPED].some((code) => reason.startsWith(code));
  return isNeeded ? reason : reason.replace(PROTOCOL_CODE, "");
}

/** YARN did not give the logs. This is usual after the end of an application. */
export const isLogsUnavailable = (reason: unknown): boolean => String(reason).startsWith(LOGS_UNAVAILABLE);

/** Without the name of the error class and the code of missing logs, which tell the user nothing. */
export function errorText(reason: unknown): string {
  const text = reason instanceof Error && reason.message ? reason.message : String(reason);
  return isLogsUnavailable(text) ? text.slice(LOGS_UNAVAILABLE.length) : text;
}
