const CONTROL_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]/;
const LINK_OR_TITLE = /\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\)/;
const CHARACTER_SET = /\x1b[()][0-9A-Z]/;

/** Programs write these codes to give their output colors, links and progress bars in a terminal. */
const TERMINAL_CODES = new RegExp([CONTROL_SEQUENCE, LINK_OR_TITLE, CHARACTER_SET].map((r) => r.source).join("|"), "g");

export const withoutColorCodes = (text: string) => text.replace(TERMINAL_CODES, "");

/** A carriage return starts the line again, so a progress bar shows only its last state. */
export function lastState(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === "\r") end--;
  return line.slice(line.lastIndexOf("\r", end - 1) + 1, end);
}
