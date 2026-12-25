import { s3Provider } from "./s3Providers";
import { addressErrors, isUrl, withFullAddresses } from "./serviceAddress";
import type { Connection, ConnectionType, SaslMechanism } from "./types";

/** The values of the connection dialog. A number is a text here, because the user can type each character. */
export interface ConnectionForm {
  enabled: boolean;
  name: string;
  url: string;
  tunneling: boolean;
  sshHost: string;
  basicAuth: boolean;
  username: string;
  password: string;
  proxyMode: "none" | "system" | "http";
  proxyHost: string;
  proxyPort: string;
  timeoutSec: string;
  masterUrl: string;
  nodeManagerUrl: string;
  jobHistoryUrl: string;
  hdfsUser: string;
  yarnUser: string;
  dataNodeUrl: string;
  standbyUrl: string;
  zeppelinUser: string;
  zeppelinPassword: string;
  zeppelinAnonymous: boolean;
  zeppelinVersion: string;
  notifyExec: boolean;
  notifySec: string;
  startFolder: string;
  hiveUri: string;
  bootstrapServers: string;
  kafkaTls: boolean;
  saslMechanism: SaslMechanism;
  registryUrl: string;
  registryUsername: string;
  registryPassword: string;
  region: string;
  awsProfile: string;
  bucket: string;
  container: string;
  endpoint: string;
}

export type FormErrors = Partial<Record<keyof ConnectionForm, string>>;

interface CredentialLabels { enable: string; user: string; password: string }

const HTTP_CREDENTIALS: CredentialLabels = {
  enable: "Enable HTTP basic authentication", user: "User name", password: "Password",
};
const AWS_CREDENTIALS: CredentialLabels = {
  enable: "Use an access key", user: "Access key ID", password: "Secret access key",
};
const CREDENTIALS: Partial<Record<ConnectionType, CredentialLabels>> = {
  kafka: { enable: "Enable SASL authentication", user: "User name", password: "Password" },
  s3: AWS_CREDENTIALS,
  azure: { enable: "", user: "Storage account", password: "Account key or SAS token" },
  glue: AWS_CREDENTIALS,
  emr: AWS_CREDENTIALS,
};
export const credentialLabels = (type: ConnectionType) => CREDENTIALS[type] ?? HTTP_CREDENTIALS;

const DEFAULT_TIMEOUT_SEC = 15;
const DEFAULT_NOTIFY_SEC = 60;
const MAX_PORT = 65535;
const HTTP_URL = /^https?:\/\/[^/]/i;
// A SAS token is the query of a URL. The app saves URLs without encryption.
const URL_WITH_LOGIN = /[?#@]/;
const AZURE_ACCOUNT = /^[a-z0-9]{3,24}$/;
const AZURE_CONTAINER = /^(?=.{3,63}$)[a-z0-9]+(-[a-z0-9]+)*$|^\$(root|web|logs)$/;
const NEEDS_URL: ReadonlySet<ConnectionType> = new Set(["spark-history", "spark-master", "yarn", "flink", "hdfs", "zeppelin"]);

export function formFrom(conn: Connection): ConnectionForm {
  const aws = conn.s3 ?? conn.glue ?? conn.emr;
  return {
    enabled: conn.enabled !== false,
    name: conn.name,
    url: conn.url ?? "",
    tunneling: conn.tunnel !== undefined,
    sshHost: conn.sftp?.sshHost ?? conn.tunnel?.sshHost ?? "",
    // Azure has no connection without a login.
    basicAuth: conn.authType === "basic" || conn.type === "azure",
    username: conn.username ?? "",
    password: "",
    proxyMode: conn.proxy?.mode ?? "none",
    proxyHost: conn.proxy?.host ?? "",
    proxyPort: String(conn.proxy?.port ?? ""),
    timeoutSec: String(conn.timeoutSec ?? DEFAULT_TIMEOUT_SEC),
    masterUrl: conn.masterUrl ?? "",
    nodeManagerUrl: conn.nodeManagerUrl ?? "",
    jobHistoryUrl: conn.jobHistoryUrl ?? "",
    hdfsUser: conn.hdfsUser ?? "",
    yarnUser: conn.yarnUser ?? "",
    dataNodeUrl: conn.dataNodeUrl ?? "",
    standbyUrl: conn.standbyUrl ?? "",
    zeppelinUser: conn.zeppelinUser ?? "",
    zeppelinPassword: "",
    zeppelinAnonymous: conn.zeppelinAnonymous !== false,
    zeppelinVersion: conn.zeppelinVersion ?? "",
    notifyExec: conn.zeppelinNotify !== false,
    notifySec: String(conn.zeppelinNotifySec ?? DEFAULT_NOTIFY_SEC),
    startFolder: conn.local?.folder ?? "",
    hiveUri: conn.hive?.uri ?? "",
    bootstrapServers: conn.kafka?.bootstrapServers ?? "",
    kafkaTls: conn.kafka?.tls === true,
    saslMechanism: conn.kafka?.saslMechanism ?? "PLAIN",
    registryUrl: conn.kafka?.schemaRegistryUrl ?? "",
    registryUsername: conn.kafka?.registryUsername ?? "",
    registryPassword: "",
    region: aws?.region ?? "",
    bucket: conn.s3?.bucket ?? "",
    container: conn.azure?.container ?? "",
    endpoint: aws?.endpoint ?? conn.azure?.endpoint ?? "",
    awsProfile: aws?.profile ?? "",
  };
}

const isPositiveInteger = (text: string) => /^\d+$/.test(text.trim()) && Number(text) > 0;
const optional = (text: string) => text.trim() || undefined;
const optionalNumber = (text: string) => (text.trim() ? Number(text) : undefined);

function proxySettings(f: ConnectionForm): Connection["proxy"] {
  if (f.proxyMode === "none") return undefined;
  // A wrong port can stay in the hidden field of a different mode.
  const port = isPositiveInteger(f.proxyPort) ? Number(f.proxyPort) : undefined;
  return { mode: f.proxyMode, host: optional(f.proxyHost), port };
}

function kafkaSettings(f: ConnectionForm): Connection["kafka"] {
  const schemaRegistryUrl = optional(f.registryUrl);
  return {
    bootstrapServers: f.bootstrapServers.trim(),
    tls: f.kafkaTls || undefined,
    saslMechanism: f.basicAuth ? f.saslMechanism : undefined,
    schemaRegistryUrl,
    registryUsername: schemaRegistryUrl && optional(f.registryUsername),
  };
}

function zeppelinSettings(f: ConnectionForm): Partial<Connection> {
  return {
    zeppelinUser: f.zeppelinAnonymous ? undefined : f.zeppelinUser.trim(),
    zeppelinAnonymous: f.zeppelinAnonymous,
    zeppelinVersion: f.zeppelinVersion || undefined,
    zeppelinNotify: f.notifyExec,
    zeppelinNotifySec: optionalNumber(f.notifySec),
  };
}

/** The settings that only this type has. */
function typeSettings(conn: Connection, f: ConnectionForm): Partial<Connection> {
  const aws = () => ({
    region: f.region.trim(),
    endpoint: optional(f.endpoint),
    profile: f.basicAuth ? undefined : optional(f.awsProfile),
  });
  switch (conn.type) {
    case "spark-history": return {
      masterUrl: optional(f.masterUrl), nodeManagerUrl: optional(f.nodeManagerUrl), jobHistoryUrl: optional(f.jobHistoryUrl),
    };
    case "yarn": return { yarnUser: optional(f.yarnUser), standbyUrl: optional(f.standbyUrl), jobHistoryUrl: optional(f.jobHistoryUrl) };
    case "hdfs": return { hdfsUser: optional(f.hdfsUser), standbyUrl: optional(f.standbyUrl), dataNodeUrl: optional(f.dataNodeUrl) };
    case "zeppelin": return zeppelinSettings(f);
    case "hive": return { hive: { uri: f.hiveUri.trim() } };
    case "kafka": return { kafka: kafkaSettings(f) };
    case "glue": return { glue: aws() };
    case "emr": return { emr: aws() };
    case "s3": return { s3: { ...aws(), bucket: f.bucket.trim(), provider: conn.s3?.provider } };
    case "azure": return { azure: { container: f.container.trim(), endpoint: optional(f.endpoint) } };
    default: return {};
  }
}

/** The connection that the form describes. `saved` is the form of the connection before the changes. */
export function connectionFrom(conn: Connection, form: ConnectionForm, saved: ConnectionForm): Connection {
  const f = withFullAddresses(conn.type, form, saved);
  const { id, groupId, type } = conn;
  const common = { id, groupId, type, name: f.name.trim(), enabled: f.enabled };
  if (type === "sftp") return { ...common, authType: "none", sftp: { sshHost: f.sshHost.trim() } };
  if (type === "local") {
    const folder = optional(f.startFolder);
    return { ...common, authType: "none", local: folder ? { folder } : undefined };
  }
  const sshHost = f.tunneling ? optional(f.sshHost) : undefined;
  return {
    ...conn,
    ...common,
    url: optional(f.url),
    authType: f.basicAuth ? "basic" : "none",
    username: f.basicAuth ? f.username.trim() : undefined,
    tunnel: sshHost ? { sshHost } : undefined,
    proxy: proxySettings(f),
    timeoutSec: optionalNumber(f.timeoutSec),
    ...typeSettings(conn, f),
  };
}

function endpointError(text: string): string | undefined {
  if (!text) return undefined;
  if (!HTTP_URL.test(text)) return "The URL must start with http:// or https://";
  return isUrl(text) ? undefined : "Enter a valid URL, for example http://host:8080";
}

function s3Errors(f: ConnectionForm, needsEndpoint: boolean): FormErrors {
  const errors: FormErrors = {};
  if (!f.bucket.trim()) errors.bucket = "Bucket is required";
  if (f.bucket.includes("/") && !f.bucket.trim().startsWith("arn:")) {
    errors.bucket = "Enter only the name of the bucket, for example lake. Do not enter a URL or a folder.";
  }
  if (f.tunneling && !f.endpoint.trim()) errors.endpoint = "An SSH tunnel needs an endpoint";
  if (needsEndpoint && !f.endpoint.trim()) errors.endpoint = "Endpoint is required";
  return errors;
}

// A pasted SAS URL has a secret, so the messages do not repeat the value.
function azureErrors(f: ConnectionForm): FormErrors {
  const errors: FormErrors = {};
  if (!AZURE_CONTAINER.test(f.container.trim())) {
    errors.container = "The container must have 3 to 63 lowercase letters, digits and single hyphens, or be $root, $web or $logs. Do not enter a URL.";
  }
  if (!f.container.trim()) errors.container = "Container is required";
  if (!AZURE_ACCOUNT.test(f.username.trim())) {
    errors.username = "The storage account must have 3 to 24 lowercase letters and digits. Do not enter a URL.";
  }
  if (URL_WITH_LOGIN.test(f.endpoint)) {
    errors.endpoint = "The endpoint cannot contain a SAS token or a login. Enter the SAS token in its own field.";
  }
  return errors;
}

function zeppelinErrors(f: ConnectionForm): FormErrors {
  const errors: FormErrors = {};
  if (!f.zeppelinAnonymous && !f.zeppelinUser.trim()) errors.zeppelinUser = "User name is required when not anonymous";
  if (f.notifySec.trim() && !/^\d+$/.test(f.notifySec.trim())) errors.notifySec = "Threshold must be a number";
  return errors;
}

function typeErrors(conn: Connection, f: ConnectionForm): FormErrors {
  switch (conn.type) {
    case "hive": return f.hiveUri.trim() ? {} : { hiveUri: "Metastore URI is required" };
    case "kafka": return f.bootstrapServers.trim() ? {} : { bootstrapServers: "Bootstrap servers are required" };
    case "s3": return s3Errors(f, s3Provider(conn.s3?.provider) !== undefined);
    case "azure": return azureErrors(f);
    case "zeppelin": return zeppelinErrors(f);
    default: return {};
  }
}

function accessErrors(type: ConnectionType, f: ConnectionForm): FormErrors {
  const errors: FormErrors = {};
  if (f.basicAuth && !f.username.trim()) errors.username = `${credentialLabels(type).user} is required`;
  if ((f.tunneling || type === "sftp") && !f.sshHost.trim()) errors.sshHost = "SSH host is required";
  if (f.proxyMode === "http" && !f.proxyHost.trim()) errors.proxyHost = "Proxy host is required";
  if (f.proxyMode === "http" && (!isPositiveInteger(f.proxyPort) || Number(f.proxyPort) > MAX_PORT)) {
    errors.proxyPort = `Port must be a number from 1 to ${MAX_PORT}`;
  }
  return errors;
}

/** The error of each field that has one. */
export function formErrors(conn: Connection, f: ConnectionForm): FormErrors {
  const { type } = conn;
  const errors: FormErrors = { ...addressErrors(type, f) };
  const invalidEndpoint = endpointError(f.endpoint.trim());
  if (invalidEndpoint) errors.endpoint = invalidEndpoint;
  if (!f.name.trim()) errors.name = "Name is required";
  if (NEEDS_URL.has(type) && !f.url.trim()) errors.url = "URL is required";
  if (["s3", "glue", "emr"].includes(type) && !f.region.trim()) errors.region = "Region is required";
  if (f.timeoutSec.trim() && !isPositiveInteger(f.timeoutSec)) errors.timeoutSec = "Timeout must be a positive number";
  return { ...errors, ...typeErrors(conn, f), ...accessErrors(type, f) };
}
