import { invoke } from "@tauri-apps/api/core";

type StartCommand = "start_csv" | "start_log";

/**
 * Asks for a file, and writes it in parts. A file that is not complete does not stay on the disk.
 * `writeParts` gives false to discard the file. The result is true only if the file was saved.
 */
export async function exportInParts(
  start: StartCommand, args: Record<string, unknown>, writeParts: (append: (text: string) => Promise<void>) => Promise<boolean>,
): Promise<boolean> {
  const id = await invoke<number | null>(start, args);
  if (id == null) return false;
  let commit = false;
  try {
    commit = await writeParts((text) => invoke("append_export", { id, text }));
  } catch (error) {
    await invoke("finish_export", { id, commit: false });
    throw error;
  }
  await invoke("finish_export", { id, commit });
  return commit;
}
