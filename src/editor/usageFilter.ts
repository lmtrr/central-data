import { language } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { languageFor } from "../zeppelin/languages";
import { codeStart, parseInterpreter } from "../zeppelin/directive";
import type { ZeppelinParagraph } from "../zeppelin/types";
import { languageExtension } from "./languages";

const SCALA_INTERPOLATION = /(?<!\w)[a-z]\w*("""[\s\S]*?"""|"(?:\\.|[^"\\\n])*")/g;
// Two dollar signs are one dollar sign in the text.
const VALUE_START = /(?<!\$)(?:\$\$)*\$(?:\{[^}]*)?$/;

/** The Scala parser of the editor gives an interpolated string as one text. */
function isScalaValue(code: string, pos: number): boolean {
  const literal = [...code.matchAll(SCALA_INTERPOLATION)].find(match => match.index < pos && pos < match.index + match[0].length);
  return !!literal && VALUE_START.test(code.slice(literal.index, pos));
}

export async function usageFilter(kind: string) {
  const extensions = await languageExtension(kind);
  const parser = EditorState.create({ extensions }).facet(language)!.parser;
  const cache = new WeakMap<Pick<ZeppelinParagraph, "id">, { text: string; tree: ReturnType<typeof parser.parse> }>();
  return {
    kind,
    accepts(cell: Pick<ZeppelinParagraph, "id">, text: string, fallback: string | null | undefined, pos: number) {
      const directive = parseInterpreter(text);
      if (languageFor(directive ?? fallback) !== kind) return false;
      const prefix = codeStart(text);
      if (pos < prefix) return false;
      let entry = cache.get(cell);
      if (entry?.text !== text) {
        entry = { text, tree: parser.parse(text.slice(prefix)) };
        cache.set(cell, entry);
      }
      const node = entry.tree.resolveInner(pos - prefix, 1);
      if (kind === "scala" && /string/i.test(node.name)) return isScalaValue(text.slice(prefix), pos - prefix);
      return !/comment|string/i.test(node.name);
    },
  };
}
