import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import type { ZeppelinCompletion } from "./live";

const IDENTIFIER = /[\p{ID_Continue}$]*/u;
const COMPLETE_IDENTIFIER = /^[\p{ID_Continue}$]*$/u;
// Below the answers of a language server, which has more detail.
const INTERPRETER_BOOST = -1;

const TYPE_BY_META: Record<string, string> = {
  keyword: "keyword", function: "function", method: "method", table: "class", view: "class",
  column: "property", schema: "namespace", database: "namespace", variable: "variable",
};

function toOption(candidate: ZeppelinCompletion): Completion {
  const meta = candidate.meta?.trim() ?? "";
  return {
    label: candidate.name,
    apply: candidate.value || candidate.name,
    detail: meta || undefined,
    type: TYPE_BY_META[meta.toLowerCase()] ?? "variable",
    boost: INTERPRETER_BOOST,
  };
}

/**
 * Completion from the interpreter that runs the paragraph. It knows the values and the tables that exist now.
 * It answers only an explicit request, because a request can start an interpreter that does not run.
 */
export function interpreterCompletion(
  complete: (buffer: string, cursor: number) => Promise<ZeppelinCompletion[]>,
): CompletionSource {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (!context.explicit) return null;
    const word = context.matchBefore(IDENTIFIER);
    const candidates = await complete(context.state.doc.toString(), context.pos).catch(() => []);
    if (context.aborted || candidates.length === 0) return null;
    return { from: word?.from ?? context.pos, options: candidates.map(toOption), validFor: COMPLETE_IDENTIFIER };
  };
}
