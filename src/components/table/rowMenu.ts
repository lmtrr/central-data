import type { MenuItem } from "../PopupMenu";

/** A delete command comes last, so it is never the first item under the pointer. */
export function withRowCommands(copyItems: MenuItem[], commands: MenuItem[]): MenuItem[] {
  const groups: MenuItem[][] = [[]];
  for (const item of commands) {
    if (item.separator) groups.push([]);
    else if (!item.danger) groups.at(-1)!.push(item);
  }
  return [...groups, copyItems, commands.filter((item) => item.danger)]
    .filter((group) => group.length)
    .flatMap((group, i) => (i > 0 ? [{ label: "", separator: true }, ...group] : group));
}
