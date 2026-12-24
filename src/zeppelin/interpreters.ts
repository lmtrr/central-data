import { DIRECTIVE, parseInterpreter } from "./helpers";
import type { ZeppelinInterpreterSetting } from "./types";

export interface InterpreterGroup {
  id: string;
  name: string;
  interpreters: string[];
}

/** Gives the interpreter that runs a cell with this text. */
export type InterpreterResolver = (text: string | null | undefined) => string | null;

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

/** Without the groups, a short name stays short. */
export function interpreterResolver(
  defaultGroup: string | null | undefined, groups: InterpreterGroup[] | null,
): InterpreterResolver {
  if (!groups) return text => parseInterpreter(text) ?? defaultGroup ?? null;
  return text => fullInterpreterName(resolveInterpreter(text ?? "", defaultGroup, groups), groups);
}

export function usesNoteDefault(text: string): boolean {
  return !DIRECTIVE.exec(text)?.[1].includes(".");
}

/** Without the groups, each cell that uses the note default can change. */
export function changesWithDefault(
  text: string, before: string | null | undefined, after: string | null | undefined, groups: InterpreterGroup[] | null,
): boolean {
  if (before === after || !usesNoteDefault(text)) return false;
  return !groups || resolveInterpreter(text, before, groups) !== resolveInterpreter(text, after, groups);
}

/** The name to write for the note default. Null removes the directive, which is not safe before options or a second directive. */
export function noteDefaultName(text: string, defaultGroup: string): string | null {
  const match = DIRECTIVE.exec(text);
  if (!match) return null;
  return match[2] || DIRECTIVE.test(text.slice(match[0].length)) ? defaultGroup : null;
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
