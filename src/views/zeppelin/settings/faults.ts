import type { PlanOp } from "../../../zeppelin/settings";
import { repositoryRequest } from "../../../zeppelin/repositories";
import type { ZeppelinInterpreterSetting, ZeppelinRepository } from "../../../zeppelin/types";

export const MIN_PORT = 1;
export const MAX_PORT = 65535;
const PORT_FAULT = `Use a port from ${MIN_PORT} to ${MAX_PORT}.`;
const HOST_FAULT = "Enter the host of the process.";
const OWNER_FAULT = "Add at least one owner, or turn off the permission.";
const NAME_FAULT = "Enter a name.";
const ARTIFACT_FAULT = "Enter the artifact of each dependency, or remove the dependency.";
const URL_FAULT = "Enter the URL of the repository.";
const UNREADABLE = "The app cannot read a password that Zeppelin stored.";
const LOGIN_FAULT = `Enter the password for the user name. ${UNREADABLE}`;
const PROXY_HOST_FAULT = "Enter the host of the proxy.";
const PROXY_LOGIN_FAULT = `Enter the password of the proxy. ${UNREADABLE}`;

const isPort = (port: number | undefined) =>
  port !== undefined && Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT;

function settingFaults({ option, dependencies }: ZeppelinInterpreterSetting): string[] {
  const faults: string[] = [];
  if (option?.isExistingProcess && !option.host?.trim()) faults.push(HOST_FAULT);
  if (option?.isExistingProcess && !isPort(option.port)) faults.push(PORT_FAULT);
  if (option?.setPermission && !option.owners?.length) faults.push(OWNER_FAULT);
  if (dependencies?.some((d) => !d.groupArtifactVersion.trim())) faults.push(ARTIFACT_FAULT);
  return faults;
}

// Zeppelin ignores a proxy that has no host or no port, and a user name that has no password.
function repositoryFaults(repository: ZeppelinRepository): string[] {
  const { url, username, password, proxyHost, proxyPort, proxyLogin, proxyPassword } = repositoryRequest(repository);
  const faults: string[] = [];
  if (!url) faults.push(URL_FAULT);
  if (username && !password) faults.push(LOGIN_FAULT);
  if (!proxyHost && !proxyPort && !proxyLogin) return faults;
  if (!proxyHost) faults.push(PROXY_HOST_FAULT);
  if (!isPort(proxyPort)) faults.push(PORT_FAULT);
  if (proxyLogin && !proxyPassword) faults.push(PROXY_LOGIN_FAULT);
  return faults;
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
