// The fields of this app hold names, URLs and paths. macOS changes such text when
// "Capitalize words automatically" or "Correct spelling automatically" is on: "hadoop" becomes "Hadoop".
const TEXT_FIELDS = "input, textarea";
const PLAIN_TEXT: Record<string, string> = { autocapitalize: "off", autocorrect: "off", spellcheck: "false" };

function makePlain(field: Element): void {
  for (const [name, value] of Object.entries(PLAIN_TEXT)) {
    if (!field.hasAttribute(name)) field.setAttribute(name, value);
  }
}

function makeFieldsPlain(node: Node): void {
  if (!(node instanceof Element)) return;
  if (node.matches(TEXT_FIELDS)) makePlain(node);
  node.querySelectorAll(TEXT_FIELDS).forEach(makePlain);
}

// Applies to the fields that are there now and to each field that the app adds later.
export function keepTypedText(root: Node = document.body): () => void {
  makeFieldsPlain(root);
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(makeFieldsPlain);
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
