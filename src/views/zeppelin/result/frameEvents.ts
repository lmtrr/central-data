const MOUSE_EVENTS = ["mousedown", "click", "dblclick", "contextmenu"] as const;
const SELECT_ALL_KEY = "a";

const modifiers = ({ altKey, ctrlKey, metaKey, shiftKey }: MouseEvent | KeyboardEvent) => ({ altKey, ctrlKey, metaKey, shiftKey });

/** Sends a copy of an event. When the app handles the copy, the frame does nothing more. */
function resend(frame: HTMLIFrameElement, event: Event, copy: Event): void {
  if (!frame.dispatchEvent(copy)) event.preventDefault();
}

function resendMouse(frame: HTMLIFrameElement, e: MouseEvent): void {
  // The system menu can copy the selected text. The app cannot read a selection of the frame.
  if (e.type === "contextmenu" && frame.contentWindow?.getSelection()?.toString()) return;
  const { left, top } = frame.getBoundingClientRect();
  resend(frame, e, new MouseEvent(e.type, {
    bubbles: true, cancelable: true, ...modifiers(e), button: e.button, detail: e.detail,
    clientX: e.clientX + left, clientY: e.clientY + top,
  }));
}

function resendKey(frame: HTMLIFrameElement, e: KeyboardEvent): void {
  // The browser selects the text of the frame with this key.
  if (e.key.toLowerCase() === SELECT_ALL_KEY && (e.metaKey || e.ctrlKey)) return;
  resend(frame, e, new KeyboardEvent(e.type, {
    bubbles: true, cancelable: true, ...modifiers(e), key: e.key, code: e.code, repeat: e.repeat,
  }));
}

/** A frame is a separate document, so its events do not reach the cell, the open menus and the shortcuts. */
export function sendEventsToApp(frame: HTMLIFrameElement): void {
  const frameDocument = frame.contentDocument;
  for (const type of MOUSE_EVENTS) frameDocument?.addEventListener(type, (e) => resendMouse(frame, e));
  frameDocument?.addEventListener("keydown", (e) => resendKey(frame, e));
}
