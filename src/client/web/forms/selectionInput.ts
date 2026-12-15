// Hand a browser selection to the textarea replacing the rendered Markdown.
// Scope it to this reader and this exact source so a different mount (including
// a remote edit arriving between the click and paint) cannot consume it.
type Entry = {
  id: string | null;
  source: string;
  start: number;
  end: number;
  input?: string | undefined;
};
const pending = new WeakMap<Document, Entry>();

// The next keyboard event can precede Effect UI's mount. While the document
// still has focus, never interpret a letter of the replacement as a shortcut.
export function bufferInput(page: Element, input: string) {
  const entry = pending.get(page.ownerDocument);
  if (!entry) return false;
  entry.input = (entry.input ?? "") + input;
  return true;
}

export function prepareInput(page: Element, entry: Entry) {
  pending.set(page.ownerDocument, entry);
}

// Rendering a dialog can take several frames on a busy page. Keep buffered
// keys until the field mounts or a new interaction supersedes this one.
export function cancelInput(page: Element) {
  pending.delete(page.ownerDocument);
}

export function placeInput(node: HTMLTextAreaElement, id: string | null) {
  const doc = node.ownerDocument;
  const entry = pending.get(doc);
  if (entry?.id === id) pending.delete(doc);
  if (!entry || entry.id !== id || node.value !== entry.source) {
    node.setSelectionRange(node.value.length, node.value.length);
    return;
  }
  node.setSelectionRange(entry.start, entry.end);
  if (entry.input === undefined) return;
  // insertText participates in native undo. Fall back for browsers without it.
  if (
    doc.activeElement !== node ||
    !doc.execCommand(entry.input ? "insertText" : "delete", false, entry.input)
  ) {
    node.setRangeText(entry.input, entry.start, entry.end, "end");
    node.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
