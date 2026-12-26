export interface ZeppelinNoteInfo {
  id: string;
  name: string;
  path?: string | null;
}

export interface ZeppelinMsg {
  type?: string | null;
  data?: string | null;
}

export interface ZeppelinResults {
  code?: string | null;
  msg?: ZeppelinMsg[] | null;
}

export interface ZeppelinFormOption {
  value: unknown;
  displayName?: string | null;
}

/** Zeppelin keeps the JSON type of a value, for example a number. */
export interface ZeppelinForm {
  displayName?: string | null;
  type?: string | null;
  defaultValue?: unknown;
  options?: ZeppelinFormOption[] | null;
  hidden?: boolean | null;
}

export interface ZeppelinParagraphSettings {
  params?: Record<string, unknown> | null;
  forms?: Record<string, ZeppelinForm> | null;
}

export interface ZeppelinParagraph {
  id: string;
  title?: string | null;
  text?: string | null;
  status?: string | null;
  user?: string | null;
  dateUpdated?: string | null;
  config?: ZeppelinParagraphConfig | null;
  settings?: ZeppelinParagraphSettings | null;
  dateStarted?: string | null;
  dateFinished?: string | null;
  progressUpdateIntervalMs?: number | null;
  results?: ZeppelinResults | null;
}

export interface ZeppelinNote {
  id: string;
  name: string;
  path?: string | null;
  defaultInterpreterGroup?: string | null;
  /** All cells share these values. */
  noteParams?: ZeppelinParagraphSettings["params"];
  noteForms?: ZeppelinParagraphSettings["forms"];
  paragraphs: ZeppelinParagraph[];
}

export interface ZeppelinParagraphJob {
  id: string;
  status?: string | null;
  started?: string | null;
  finished?: string | null;
  progress?: string | null;
}

export interface ZeppelinNoteJobs {
  id: string;
  isRunning: boolean;
  paragraphs: ZeppelinParagraphJob[];
}

export interface ZeppelinOutputConfig {
  graph?: { height?: number | string; [key: string]: unknown } | null;
  /** Only this app uses this field. Zeppelin keeps it. */
  textHeight?: number;
  [key: string]: unknown;
}

export interface ZeppelinParagraphConfig {
  editorHide?: boolean;
  tableHide?: boolean;
  colWidth?: number | string;
  runOnSelectionChange?: boolean;
  /** The key is the index of the output. An older note has an array. */
  results?: Record<string, ZeppelinOutputConfig> | ZeppelinOutputConfig[];
  [key: string]: unknown;
}

interface ZeppelinInterpreterRef {
  name: string;
  class?: string;
  [key: string]: unknown;
}

// Zeppelin gives a checkbox as a JSON boolean and some numbers as JSON numbers.
export type ZeppelinPropertyValue = string | number | boolean;

export interface ZeppelinInterpreterProperty {
  name?: string;
  value?: ZeppelinPropertyValue;
  type?: string;
  description?: string;
  defaultValue?: ZeppelinPropertyValue;
  [key: string]: unknown;
}

export interface ZeppelinDependency {
  groupArtifactVersion: string;
  exclusions?: string[];
  [key: string]: unknown;
}

interface ZeppelinSettingOption {
  remote?: boolean;
  port?: number;
  host?: string;
  isExistingProcess?: boolean;
  setPermission?: boolean;
  owners?: string[];
  perNote?: string;
  perUser?: string;
  [key: string]: unknown;
}

export interface ZeppelinInterpreterSetting {
  id: string;
  name: string;
  group: string;
  properties?: Record<string, ZeppelinInterpreterProperty>;
  dependencies?: ZeppelinDependency[];
  option?: ZeppelinSettingOption;
  interpreterGroup?: ZeppelinInterpreterRef[];
  status?: string;
  errorReason?: string | null;
  [key: string]: unknown;
}

export interface ZeppelinRepository {
  id: string;
  url?: string;
  username?: string;
  password?: string;
  proxy?: {
    protocol?: string;
    host?: string;
    port?: number;
    login?: string;
    password?: string;
  } | null;
  [key: string]: unknown;
}
