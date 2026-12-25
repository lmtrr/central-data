import type { PlanOp } from "../../../zeppelin/settings";
import type { ZeppelinInterpreterSetting, ZeppelinRepository } from "../../../zeppelin/types";

export const MIN_PORT = 1;
export const MAX_PORT = 65535;
const PORT_FAULT = `Use a port from ${MIN_PORT} to ${MAX_PORT}.`;
const OWNER_FAULT = "Add at least one owner, or turn off the permission.";
const NAME_FAULT = "Enter a name.";
const ARTIFACT_FAULT = "Enter the artifact of each dependency, or remove the dependency.";

const isPort = (port: number | undefined) =>
  port !== undefined && Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT;

function settingFaults({ option, dependencies }: ZeppelinInterpreterSetting): string[] {
  const faults: string[] = [];
  if (option?.isExistingProcess && !isPort(option.port)) faults.push(PORT_FAULT);
  if (option?.setPermission && !option.owners?.length) faults.push(OWNER_FAULT);
  if (dependencies?.some((d) => !d.groupArtifactVersion.trim())) faults.push(ARTIFACT_FAULT);
  return faults;
}

function repositoryFaults({ proxy }: ZeppelinRepository): string[] {
  return proxy?.port && !isPort(proxy.port) ? [PORT_FAULT] : [];
}

/** The faults that the server does not refuse, or refuses without a clear message. */
export function opFaults(op: PlanOp): string[] {
  switch (op.kind) {
    case "setting.create": return [...(op.setting.name.trim() ? [] : [NAME_FAULT]), ...settingFaults(op.setting)];
    case "setting.update": return settingFaults(op.setting);
    case "repo.add": return repositoryFaults(op.repository);
    default: return [];
  }
}
