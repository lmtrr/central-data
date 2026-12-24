/** Programs write these codes to give their output colors in a terminal. */
const TERMINAL_CODE = /\x1b\[[\d;]*[A-Za-z]/g;

export const withoutColorCodes = (text: string) => text.replace(TERMINAL_CODE, "");
