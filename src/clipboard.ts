import { copyText } from "./contextmenu";
import { reportError } from "./status";

export const copyOrReport = (text: string): void => void copyText(text).catch(reportError);
