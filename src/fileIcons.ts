import File from "lucide-solid/icons/file";
import FileArchive from "lucide-solid/icons/file-archive";
import FileImage from "lucide-solid/icons/file-image";
import FileSpreadsheet from "lucide-solid/icons/file-spreadsheet";
import FileText from "lucide-solid/icons/file-text";
import Folder from "lucide-solid/icons/folder";

export type FileKind = "table" | "text" | "image" | "archive" | "other";

const EXTENSIONS: Record<Exclude<FileKind, "other">, string[]> = {
  table: ["parquet", "orc", "avro", "csv", "tsv"],
  text: [
    "txt", "log", "out", "err", "json", "jsonl", "ndjson", "xml", "yaml", "yml", "toml", "ini", "conf", "cfg",
    "properties", "md", "html", "sql", "py", "sh", "scala", "java",
  ],
  image: ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "tif", "tiff", "heic"],
  archive: ["zip", "gz", "tgz", "tar", "bz2", "xz", "zst", "7z", "rar", "jar", "war", "whl"],
};

const KIND_BY_EXTENSION = new Map(
  (Object.keys(EXTENSIONS) as (keyof typeof EXTENSIONS)[])
    .flatMap((kind) => EXTENSIONS[kind].map((extension): [string, FileKind] => [extension, kind])),
);

const ICONS: Record<FileKind, typeof File> = {
  table: FileSpreadsheet,
  text: FileText,
  image: FileImage,
  archive: FileArchive,
  other: File,
};

export function fileKind(name: string): FileKind {
  const dot = name.lastIndexOf(".");
  // A dot at the start makes a hidden file and not an extension.
  if (dot <= 0) return "other";
  return KIND_BY_EXTENSION.get(name.slice(dot + 1).toLowerCase()) ?? "other";
}

export const itemIcon = (name: string, isFolder: boolean) => (isFolder ? Folder : ICONS[fileKind(name)]);
