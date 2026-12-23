// The code of a stopped transfer stays, because the transfers look for it.
const PROTOCOL_CODE = /^-32(?!011)\d{3}: /;

export const withoutProtocolCode = (reason: string): string => reason.replace(PROTOCOL_CODE, "");

/** Without the name of the error class, which tells the user nothing. */
export const errorText = (reason: unknown): string =>
  (reason instanceof Error && reason.message ? reason.message : String(reason));
