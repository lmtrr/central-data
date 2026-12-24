import { DIRECTIVE } from "./helpers";
import type { ZeppelinInterpreterSetting } from "./types";

export interface InterpreterGroup {
  id: string;
  name: string;
  interpreters: string[];
}

export function groupsFromSettings(settings: ZeppelinInterpreterSetting[]): InterpreterGroup[] {
  return settings.map(({ id, name, interpreterGroup }) => ({
    id, name, interpreters: (interpreterGroup ?? []).map(item => item.name),
  }));
}

export function hasInterpreter(text: string): boolean {
  return DIRECTIVE.test(text);
}

/** Zeppelin looks for a short name in the default group first, and then as the name of a group. */
export function resolveInterpreter(
  text: string, defaultGroup: string | null | undefined, groups: InterpreterGroup[] | null,
): string | null {
  const written = DIRECTIVE.exec(text)?.[1];
  if (!written) return defaultGroup || null;
  const inDefault = groups?.find(group => group.name === defaultGroup)?.interpreters.includes(written);
  return inDefault ? `${defaultGroup}.${written}` : written;
}

/** The name of a group runs the first interpreter of that group. */
export function fullInterpreterName(name: string | null, groups: InterpreterGroup[]): string | null {
  const first = groups.find(group => group.name === name)?.interpreters[0];
  return first ? `${name}.${first}` : name;
}

/** The change replaces the text from the start to `to`. A null name removes the directive. */
export function interpreterChange(text: string, name: string | null): { to: number; insert: string } {
  const match = DIRECTIVE.exec(text);
  if (!match) return { to: 0, insert: name === null ? "" : `%${name}\n` };
  if (name === null) return { to: match[0].length, insert: "" };
  const start = match[0].indexOf("%") + 1;
  return { to: start + match[1].length, insert: text.slice(0, start) + name };
}

export function withInterpreter(text: string, name: string | null): string {
  const { to, insert } = interpreterChange(text, name);
  return insert + text.slice(to);
}

export function codeStart(text: string): number {
  return DIRECTIVE.exec(text)?.[0].length ?? 0;
}
