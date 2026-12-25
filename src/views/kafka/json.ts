const MAX_JSON_DEPTH = 20;
const JSON_TOKENS = /"[^"\\]*(?:\\.[^"\\]*)*"|\{\s*\}|\[\s*\]|[{}[\],:]|\s+/g;

/** Returns null when the text is not a JSON object or array, or when its nesting is too deep to show. */
export function prettyJson(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object") return null;
  } catch {
    return null;
  }
  // JSON.stringify would change numbers that are larger than 2^53, so only the spaces change here.
  let depth = 0;
  let tooDeep = false;
  const newLine = () => `\n${"  ".repeat(depth)}`;
  const pretty = text.replace(JSON_TOKENS, (token) => {
    tooDeep ||= depth > MAX_JSON_DEPTH;
    if (tooDeep) return "";
    if (token.startsWith('"')) return token;
    if (!token.trim()) return "";
    if (token.length > 1) return token[0] + token[token.length - 1];
    switch (token) {
      case "{": case "[": depth++; return token + newLine();
      case "}": case "]": depth--; return newLine() + token;
      case ",": return token + newLine();
      default: return `${token} `;
    }
  });
  return tooDeep ? null : pretty;
}
