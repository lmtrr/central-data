import { promptDialog } from "../../../dialogs";

export const usedNameError = (name: string) => `"${name}" already exists.`;

export async function askNewName(title: string, isUsed: (name: string) => boolean): Promise<string | null> {
  const answer = await promptDialog({
    title, placeholder: "Name", confirmLabel: "Add",
    problem: (name) => {
      if (!name) return "Enter a name.";
      return isUsed(name) ? usedNameError(name) : null;
    },
  });
  return answer?.trim() ?? null;
}
