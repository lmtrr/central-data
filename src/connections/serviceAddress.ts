import type { Connection, ConnectionType } from "./types";

type AddressField =
  | "url" | "masterUrl" | "nodeManagerUrl" | "jobHistoryUrl" | "dataNodeUrl" | "standbyUrl" | "registryUrl" | "bootstrapServers" | "hiveUri";
type WebScheme = "http" | "https";

interface WebService {
  label: string;
  example: string;
  port: number;
  // The first port is the default port for https.
  tlsPorts?: number[];
  schemes?: Record<string, WebScheme>;
  rpcScheme?: string;
  // The path of a web page of the service, from the "/" before the page to the end.
  // A proxy path can have the same names, so the expression must match only a clear page.
  page?: RegExp;
  /** The app adds this path to the address for each request. */
  apiPath?: string;
}

interface ServerList { example: string; port: number; listScheme: "thrift" | null }

const WEBHDFS = { schemes: { webhdfs: "http", swebhdfs: "https" }, rpcScheme: "hdfs", apiPath: "/webhdfs/v1" } as const;

const SERVICES = {
  nameNode: { label: "NameNode", example: "namenode:9870", port: 9870, tlsPorts: [9871, 50470], page: /\/(dfshealth|explorer|index)\.html(\?.*)?$/, ...WEBHDFS },
  dataNode: { label: "DataNode", example: "datanode:9864", port: 9864, tlsPorts: [9865, 50475], page: /\/(datanode|index)\.html(\?.*)?$/, ...WEBHDFS },
  sparkHistory: { label: "Spark History server", example: "spark:18080", port: 18080, apiPath: "/api/v1", page: /\/history\/(application_\d+_\d+|app-\d{14}-\d+|local-\d+|spark-[0-9a-f]{32}|spark-application-\d+)([/?].*)?$/ },
  sparkMaster: { label: "Spark master", example: "master:8080", port: 8080, rpcScheme: "spark", page: /\/app\/?\?(.*&)?appId=.*$/ },
  zeppelin: { label: "Zeppelin server", example: "zeppelin:8080", port: 8080 },
  resourceManager: {
    label: "ResourceManager", example: "resourcemanager:8088", port: 8088, tlsPorts: [8090], apiPath: "/ws/v1/cluster",
    page: /(^\/cluster\/?(\?.*)?|\/cluster\/(about|app|appattempt|apps|cluster|container|nodelabels|nodes|scheduler)([/?].*)?|\/ui2(\/(index\.html)?)?(\?.*)?)$/,
  },
  nodeManager: {
    label: "NodeManager", example: "nodemanager:8042", port: 8042, tlsPorts: [8044], apiPath: "/ws/v1/node",
    page: /(^\/node\/?(\?.*)?|\/node\/(node|allApplications|allContainers|application|container|containerlogs)([/?].*)?)$/,
  },
  jobHistory: {
    label: "JobHistory server", example: "jobhistory:19888", port: 19888, tlsPorts: [19890], apiPath: "/ws/v1/history",
    page: /(^\/jobhistory\/?(\?.*)?|\/jobhistory\/(about|app|attempts|conf|job|jobcounters|logs|singletaskcounter|task|taskcounters|tasks)([/?].*)?)$/,
  },
  flink: { label: "JobManager", example: "jobmanager:8081", port: 8081 },
  schemaRegistry: { label: "schema registry", example: "registry:8081", port: 8081 },
  kafkaBroker: { example: "broker:9092", port: 9092, listScheme: null },
  hiveMetastore: { example: "metastore:9083", port: 9083, listScheme: "thrift" },
} satisfies Record<string, WebService | ServerList>;

export type ServiceName = keyof typeof SERVICES;

const ADDRESS_FIELDS: Partial<Record<ConnectionType, Partial<Record<AddressField, ServiceName>>>> = {
  "spark-history": { url: "sparkHistory", masterUrl: "sparkMaster", nodeManagerUrl: "nodeManager", jobHistoryUrl: "jobHistory" },
  "spark-master": { url: "sparkMaster" },
  yarn: { url: "resourceManager", standbyUrl: "resourceManager", jobHistoryUrl: "jobHistory" },
  flink: { url: "flink" },
  hdfs: { url: "nameNode", standbyUrl: "nameNode", dataNodeUrl: "dataNode" },
  zeppelin: { url: "zeppelin" },
  kafka: { bootstrapServers: "kafkaBroker", registryUrl: "schemaRegistry" },
  hive: { hiveUri: "hiveMetastore" },
};

const FULL_URL = /^https?:\/\/[^/]/i;
const SCHEME = /^([a-z][a-z0-9+.-]*):\/\//i;
const SCHEME_AND_HOST = /^(?:[a-z][a-z0-9+.-]*:\/\/)?[^/?]*/i;
const HOST_PORT_PATH = /^(\[[^\]\s]+\]|[^\s:/?#@[\]]+)(?::(\d+))?(\/\S*)?$/;

// URL.canParse needs Safari 17, and the web view of macOS 13 can be older.
export function isUrl(text: string): boolean {
  // The URL class encodes a space in the path, but the sidecar refuses it.
  if (/\s/.test(text)) return false;
  try {
    new URL(text);
    return true;
  } catch {
    return false;
  }
}

const schemeOf = (text: string) => SCHEME.exec(text)?.[1].toLowerCase();

function splitAddress(text: string): { host: string; port?: number; path: string } | undefined {
  const match = HOST_PORT_PATH.exec(text.replace(SCHEME, ""));
  if (!match) return undefined;
  const [, host, digits, path = ""] = match;
  const port = digits ? Number(digits) : undefined;
  if (port === 0 || !isUrl(`http://${host}:${port ?? ""}`)) return undefined;
  return { host, port, path };
}

const hasLogin = (text: string) => /^[^/?#]*@/.test(text.replace(SCHEME, ""));

function withoutApi(path: string, apiPath: string): string {
  const start = path.indexOf(apiPath);
  const next = path[start + apiPath.length];
  return start >= 0 && (next === undefined || next === "/" || next === "?") ? path.slice(0, start) : path;
}

function withoutPage(text: string, { page, apiPath }: WebService): string {
  const [address] = text.split("#");
  const server = SCHEME_AND_HOST.exec(address)?.[0] ?? "";
  const fullPath = address.slice(server.length);
  const path = apiPath ? withoutApi(fullPath, apiPath) : fullPath;
  const [basePath] = (page ? path.replace(page, "") : path).split("?");
  const base = server + basePath;
  return base === text ? text : base.replace(/\/+$/, "");
}

function fullUrl(input: string, service: WebService): string | undefined {
  if (hasLogin(input)) return undefined;
  const text = withoutPage(input, service);
  if (FULL_URL.test(text)) return isUrl(text) ? text : undefined;
  const scheme = schemeOf(text);
  const givenScheme = scheme && service.schemes?.[scheme];
  if (scheme && !givenScheme) return undefined;
  const address = splitAddress(text);
  if (!address) return undefined;
  const { host, port, path } = address;
  const { tlsPorts = [] } = service;
  const urlScheme = givenScheme || (port && tlsPorts.includes(port) ? "https" : "http");
  const defaultPort = urlScheme === "https" ? tlsPorts[0] : service.port;
  return `${urlScheme}://${host}:${port ?? defaultPort}${path}`;
}

function fullServer(text: string, { port: defaultPort, listScheme }: ServerList): string | undefined {
  const scheme = schemeOf(text);
  if (scheme && scheme !== listScheme) return undefined;
  const address = splitAddress(text);
  if (!address || !["", "/"].includes(address.path)) return undefined;
  return `${listScheme ? `${listScheme}://` : ""}${address.host}:${address.port ?? defaultPort}`;
}

function fullServerList(text: string, service: ServerList): string | undefined {
  const servers = text.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => fullServer(entry, service));
  return servers.every(Boolean) ? servers.join(",") : undefined;
}

function webAddressError(text: string, { label, example, rpcScheme }: WebService): string {
  if (hasLogin(text)) return "Do not put a login in the address. Enter it in the fields for the login.";
  if (rpcScheme && schemeOf(text) === rpcScheme) {
    return `${rpcScheme}:// is the RPC address. Enter the web address of the ${label}, for example ${example}`;
  }
  return `Enter a valid address, for example ${example}`;
}

/** With an error, `url` is the text that the user entered. */
export function parseAddress(input: string, name: ServiceName): { url: string; error?: string } {
  const text = input.trim();
  const service: WebService | ServerList = SERVICES[name];
  if ("listScheme" in service) {
    const list = fullServerList(text, service);
    return list ? { url: list } : { url: text, error: `Enter host:port, for example ${service.example}` };
  }
  const url = fullUrl(text, service);
  return url ? { url } : { url: text, error: webAddressError(text, service) };
}

type AddressValues = Partial<Record<AddressField, string>>;

function parseAddresses(type: ConnectionType, values: AddressValues) {
  return (Object.entries(ADDRESS_FIELDS[type] ?? {}) as [AddressField, ServiceName][]).flatMap(([field, service]) => {
    const text = values[field]?.trim();
    return text ? [{ field, ...parseAddress(text, service) }] : [];
  });
}

/** A full URL that is the same as in `saved` keeps its text, because a second parse could cut its path. */
export function withFullAddresses<T extends AddressValues>(type: ConnectionType, values: T, saved: AddressValues = {}): T {
  const isKept = (field: AddressField) => values[field] === saved[field] && FULL_URL.test(values[field] ?? "");
  const parsed = parseAddresses(type, values).filter(({ field }) => !isKept(field));
  return { ...values, ...Object.fromEntries(parsed.map(({ field, url }) => [field, url])) };
}

export function addressErrors(type: ConnectionType, values: AddressValues): AddressValues {
  return Object.fromEntries(parseAddresses(type, values).flatMap(({ field, error }) => (error ? [[field, error]] : [])));
}

export function withHdfsUrls(conn: Connection): Connection {
  return conn.type === "hdfs" ? withFullAddresses(conn.type, conn) : conn;
}
