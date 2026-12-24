const COMPOSITION_KEY_CODE = 229;

/** True for a key that belongs to an input method. WebKit ends the composition before it sends the last key. */
export const isComposingKey = (e: KeyboardEvent) => e.isComposing || e.keyCode === COMPOSITION_KEY_CODE;
