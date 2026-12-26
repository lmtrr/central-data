

export function is404(error: unknown): boolean {
  return /\bHTTP 404\b/i.test(String(error));
}
