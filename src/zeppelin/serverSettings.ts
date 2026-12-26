import type { ZeppelinInterpreterProperty, ZeppelinInterpreterSetting } from "./types";

/** The form of a setting in Zeppelin 0.7: a property is only its value, and the owners have the name "users". */
interface OldServerSetting {
  id: string;
  name: string;
  group: string;
  properties?: Record<string, string>;
  option?: { users?: string[]; [key: string]: unknown };
}

export type ServerSetting = ZeppelinInterpreterSetting | OldServerSetting;

export function isOldForm(setting: ServerSetting): setting is OldServerSetting {
  return Object.values(setting.properties ?? {}).some((property) => typeof property === "string");
}

export function settingOfServer(setting: ServerSetting): ZeppelinInterpreterSetting {
  if (!isOldForm(setting)) return setting;
  const { users = [], ...option } = setting.option ?? {};
  const properties = Object.entries(setting.properties ?? {})
    .map(([name, value]): [string, ZeppelinInterpreterProperty] => [name, { name, value, type: "string" }]);
  return { ...setting, properties: Object.fromEntries(properties), option: { ...option, owners: users } };
}

/** Zeppelin 0.7 answers a property in the new form with the status 500. */
export function oldSettingRequest(setting: ZeppelinInterpreterSetting): ServerSetting {
  const { owners = [], ...option } = setting.option ?? {};
  const properties = Object.entries(setting.properties ?? {})
    .map(([name, property]): [string, string] => [name, String(property.value ?? "")]);
  return { ...setting, properties: Object.fromEntries(properties), option: { ...option, users: owners } };
}
