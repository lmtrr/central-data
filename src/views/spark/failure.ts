const TRACEBACK = "Traceback (most recent call last)";

/** The line that tells the cause. A Python error has it at the end of its traceback, and not at the start. */
export function errorSummary(text: string): string {
  const lines = text.split("\n");
  const traceback = lines.findIndex((line) => line.includes(TRACEBACK));
  const cause = traceback < 0 ? undefined : lines.slice(traceback + 1).find((line) => /^\S/.test(line));
  return (cause ?? lines[0]).trim();
}
