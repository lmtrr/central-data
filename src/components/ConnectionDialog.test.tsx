// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { Connection } from "../connections/types";
import { clearMessages, messages } from "../status";
import { setState, state } from "../store";
import KafkaView from "../views/KafkaView";
import { queryClient } from "../views/spark/query";
import ConnectionDialog from "./ConnectionDialog";

const invoke = vi.hoisted(() => vi.fn());
const openFolder = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openFolder }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  queryClient.clear();
  clearMessages();
  setState({ connections: [] });
});

function open(conn: Partial<Connection>, isNew = true) {
  invoke.mockImplementation(async (command: string) => (command === "sidecar_call" ? [] : null));
  const onSaved = vi.fn();
  render(() => (
    <ConnectionDialog isNew={isNew} conn={{ id: "c1", name: "Test", authType: "none", type: "s3", ...conn }} onClose={vi.fn()} onSaved={onSaved} />
  ));
  return onSaved;
}

const type = (label: string | RegExp, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });

it("saves an S3 access key ID in the connection and its secret only in the keychain", async () => {
  const onSaved = open({ s3: { region: "us-east-1", bucket: "logs" } });
  fireEvent.click(screen.getByLabelText("Use an access key"));
  type("Access key ID", "AKIA");
  type("Secret access key", "hidden");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const saved = onSaved.mock.calls[0][0];
  expect(saved).toMatchObject({ username: "AKIA", authType: "basic" });
  expect(JSON.stringify(saved)).not.toContain("hidden");
  expect(invoke).toHaveBeenCalledWith("secrets_set", { passwords: { "c1": "hidden" } });
});

it("saves an AWS profile only for an S3 connection without an access key", async () => {
  const s3 = { region: "us-east-1", bucket: "logs", profile: "staging" };
  let onSaved = open({ s3 });
  fireEvent.input(screen.getByLabelText(/^AWS profile/), { target: { value: " prod " } });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].s3.profile).toBe("prod");

  cleanup();
  onSaved = open({ s3 });
  fireEvent.click(screen.getByLabelText("Use an access key"));
  type("Access key ID", "AKIA");
  type("Secret access key", "hidden");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].s3.profile).toBeUndefined();
});

it("tests a Kafka connection with its security settings and its stored password", async () => {
  open({
    type: "kafka", authType: "basic", username: "app",
    kafka: { bootstrapServers: "broker:9093", tls: true, saslMechanism: "SCRAM-SHA-512" },
  });
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText("Connected. 0 topics");
  expect(invoke).toHaveBeenCalledWith("sidecar_call", {
    method: "kafka.topics",
    connectionId: "c1",
    params: expect.objectContaining({
      bootstrapServers: "broker:9093", tls: true, saslMechanism: "SCRAM-SHA-512", username: "app",
    }),
  });
});

it("keeps the login of the schema registry apart from the login of Kafka", async () => {
  const onSaved = open({ type: "kafka", kafka: { bootstrapServers: "broker:9092" } });
  type(/^Schema registry URL/, "ftp://registry:8081");
  fireEvent.click(screen.getByText("Save"));
  expect(await screen.findByText("Enter a valid address, for example registry:8081")).toBeTruthy();
  type(/^Schema registry URL/, "registry:8081");
  type("Registry user (optional)", "me");
  type("Registry password", "hidden");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const saved = onSaved.mock.calls[0][0];
  expect(saved.kafka).toMatchObject({ schemaRegistryUrl: "http://registry:8081", registryUsername: "me" });
  expect(JSON.stringify(saved)).not.toContain("hidden");
  expect(invoke).toHaveBeenCalledWith("secrets_set", { passwords: { "c1:registry": "hidden" } });
});

it("tells when Kafka answers and the schema registry does not", async () => {
  open({ type: "kafka", kafka: { bootstrapServers: "broker:9092", schemaRegistryUrl: "http://registry:8081" } });
  invoke.mockImplementation(async (_command: string, args: { method?: string }) => {
    if (args?.method === "kafka.subjects") throw new Error("no answer");
    return [];
  });
  fireEvent.click(screen.getByText("Test connection"));
  expect(await screen.findByText(/Kafka is connected, but the schema registry is not/)).toBeTruthy();
});

it("changes the keychain only when a connection stops its login", async () => {
  const deleted = () => invoke.mock.calls.filter(([command]) => command === "secret_delete").map(([, args]) => args.connectionId);
  const s3 = { region: "us-east-1", bucket: "logs" };
  let onSaved = open({ s3 }, false);
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(deleted()).toEqual([]);
  expect(invoke.mock.calls.filter(([command]) => command.startsWith("secret_"))).toEqual([]);

  cleanup();
  onSaved = open({ s3, authType: "basic", username: "AKIA" }, false);
  fireEvent.click(screen.getByLabelText("Use an access key"));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(deleted()).toEqual(["c1"]);
});

it("requires the endpoint of an S3 provider and keeps the provider", async () => {
  const onSaved = open({ authType: "basic", s3: { provider: "r2", region: "auto", bucket: "" } });
  screen.getByText("New Cloudflare R2 connection");
  type("Bucket", "lake");
  type("Access key ID", "key");
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Endpoint is required");
  expect(onSaved).not.toHaveBeenCalled();

  fireEvent.input(screen.getByPlaceholderText("https://<account ID>.r2.cloudflarestorage.com"), {
    target: { value: "https://account.r2.cloudflarestorage.com" },
  });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].s3).toMatchObject({
    provider: "r2", region: "auto", bucket: "lake", endpoint: "https://account.r2.cloudflarestorage.com",
  });
});

it("asks for the bucket in the host name only for a provider that needs it", async () => {
  const listed = () => invoke.mock.calls.filter(([command]) => command === "sidecar_call").at(-1)![1].params;
  const s3 = { region: "r", bucket: "b", endpoint: "https://server" };
  open({ s3: { ...s3, provider: "oss" } });
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText("Connected.");
  expect(listed().bucketInHost).toBe(true);
  cleanup();
  open({ s3: { ...s3, provider: "minio" } });
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText("Connected.");
  expect(listed().bucketInHost).toBeUndefined();
});

it.each(["glue", "emr"] as const)("saves an AWS %s connection with its region and profile", async (service) => {
  const onSaved = open({ type: service });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Region is required");
  fireEvent.input(screen.getByPlaceholderText("us-east-1"), { target: { value: "eu-west-1" } });
  fireEvent.input(screen.getByPlaceholderText("default"), { target: { value: "etl" } });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0][service]).toEqual({ region: "eu-west-1", profile: "etl" });
});

it("saves the proxy of an S3 connection and requires its host and port", async () => {
  const onSaved = open({ s3: { region: "us-east-1", bucket: "logs" } });
  fireEvent.change(screen.getByLabelText("Proxy"), { target: { value: "http" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Proxy host is required");
  await screen.findByText("Port must be a number from 1 to 65535");
  type(/^Proxy host/, "proxy.local");
  type(/^Port/, "3128");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].proxy).toEqual({ mode: "http", host: "proxy.local", port: 3128 });
});

it("saves an Azure connection with its key only in the keychain", async () => {
  const onSaved = open({ type: "azure" });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Storage account is required");
  await screen.findByText("Container is required");
  type(/^Storage account/, "acct");
  type(/^Container/, "data");
  type("Account key or SAS token", "?sv=1&sig=hidden");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  const saved = onSaved.mock.calls[0][0];
  expect(saved).toMatchObject({ username: "acct", authType: "basic", azure: { container: "data" } });
  expect(JSON.stringify(saved)).not.toContain("hidden");
  expect(invoke).toHaveBeenCalledWith("secrets_set", { passwords: { "c1": "?sv=1&sig=hidden" } });
});

it("refuses an Azure endpoint with a SAS token", async () => {
  const onSaved = open({ type: "azure", authType: "basic", username: "acct", azure: { container: "data" } });
  type(/^Endpoint/, "https://acct.blob.core.windows.net/?sv=1&sig=hidden");
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/The endpoint cannot contain a SAS token/);
  expect(onSaved).not.toHaveBeenCalled();
  expect(JSON.stringify(invoke.mock.calls)).not.toContain("hidden");
});

it("refuses a SAS URL as the container or the account of an Azure connection", async () => {
  const sasUrl = "https://acct.blob.core.windows.net/data?sv=1&sig=hidden";
  const onSaved = open({ type: "azure" });
  type(/^Storage account/, sasUrl);
  type(/^Container/, sasUrl);
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/^The storage account must have 3 to 24 lowercase letters and digits/);
  await screen.findByText(/^The container must have 3 to 63 lowercase letters, digits and single hyphens/);
  expect(onSaved).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("hidden");
});

it.each([["devstoreaccount1", "my-data-1"], ["acct", "$root"], ["acct", "$web"], ["acct", "$logs"]])(
  "accepts the Azure account %s with the container %s", async (username, container) => {
    const onSaved = open({ type: "azure" });
    type(/^Storage account/, username);
    type(/^Container/, container);
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

it("refuses a URL with another scheme and a port that does not exist, and shows the error of a closed section", async () => {
  const onSaved = open({ type: "yarn", url: "ftp://rm:8088", jobHistoryUrl: "ftp://jh:19888", proxy: { mode: "http", host: "proxy", port: 70000 } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Enter a valid address, for example resourcemanager:8088");
  screen.getByText("Enter a valid address, for example jobhistory:19888");
  screen.getByText("Port must be a number from 1 to 65535");
  type(/^URL/, "http://rm:8088");
  type(/^JobHistory URL/, "https://jh:19888");
  type(/^Port/, "3128");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
});

it("saves an HDFS address without a scheme as a full URL", async () => {
  const onSaved = open({ type: "hdfs" });
  type(/^URL/, "namenode:9870");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].url).toBe("http://namenode:9870");
});

it("saves the address of a page from the browser without the page", async () => {
  const onSaved = open({ type: "hdfs" });
  type(/^URL/, "http://namenode:9870/dfshealth.html#tab-overview");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].url).toBe("http://namenode:9870");
});

it("keeps a saved full address that the user does not change, in a test and after a change of the name", async () => {
  const url = "https://gateway/cluster";
  const onSaved = open({ type: "yarn", url }, false);
  type(/^Name/, "New name");
  fireEvent.click(screen.getByText("Test connection"));
  await waitFor(() => expect(callsOf("sidecar_call")).toMatchObject([{ params: { baseUrl: url } }]));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toMatchObject({ name: "New name", url });
});

it.each<[Partial<Connection>, object, object]>([
  [
    { type: "spark-history", url: "spark", masterUrl: "master", nodeManagerUrl: "nm:8044", jobHistoryUrl: "jh" },
    { url: "http://spark:18080", masterUrl: "http://master:8080", nodeManagerUrl: "https://nm:8044", jobHistoryUrl: "http://jh:19888" },
    { baseUrl: "http://spark:18080" },
  ],
  [
    { type: "kafka", kafka: { bootstrapServers: "b1, b2:9093", schemaRegistryUrl: "registry" } },
    { kafka: { bootstrapServers: "b1:9092,b2:9093", schemaRegistryUrl: "http://registry:8081" } },
    { bootstrapServers: "b1:9092,b2:9093", schemaRegistryUrl: "http://registry:8081" },
  ],
  [{ type: "hive", hive: { uri: "metastore" } }, { hive: { uri: "thrift://metastore:9083" } }, { uri: "thrift://metastore:9083" }],
])("tests and saves the short addresses of %o as full addresses", async (conn, saved, params) => {
  const onSaved = open(conn);
  fireEvent.click(screen.getByText("Test connection"));
  await waitFor(() => expect(callsOf("sidecar_call")[0]).toMatchObject({ params }));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toMatchObject(saved);
});

it.each<[Partial<Connection>, string]>([
  [{ type: "kafka", kafka: { bootstrapServers: "http://broker:9092" } }, "Enter host:port, for example broker:9092"],
  [{ type: "hive", hive: { uri: "http://metastore:9083" } }, "Enter host:port, for example metastore:9083"],
  [{ s3: { region: "us-east-1", bucket: "logs", endpoint: "minio:9000" } }, "The URL must start with http:// or https://"],
])("does not save the address of %o", async (conn, error) => {
  const onSaved = open(conn);
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(error);
  expect(onSaved).not.toHaveBeenCalled();
});

it.each(["http://rm2 :8088", "http://rm2:port", "http://rm2:8088/a b"])("refuses the URL %s, which no server can have", async (standbyUrl) => {
  const onSaved = open({ type: "yarn", url: "http://rm1:8088", standbyUrl });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => screen.getByText("Enter a valid address, for example resourcemanager:8088"));
  expect(onSaved).not.toHaveBeenCalled();
});

it("saves the YARN user without a password, and a test sends it", async () => {
  const onSaved = open({ type: "yarn", url: "http://rm1:8088" });
  type(/^YARN user/, " etl ");
  fireEvent.click(screen.getByText("Test connection"));
  await waitFor(() => expect(callsOf("sidecar_call")).toMatchObject([{ params: { yarnUser: "etl" } }]));
  await waitFor(() => screen.getByText(/^Connected/));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toMatchObject({ yarnUser: "etl", authType: "none" });
});

it("saves the second NameNode as a full URL, and a test sends it", async () => {
  const onSaved = open({ type: "hdfs", url: "http://nn1:9870" });
  fireEvent.click(screen.getByText("Extended connection settings"));
  type(/^Second NameNode URL/, "nn2:9870");
  fireEvent.click(screen.getByText("Test connection"));
  await waitFor(() => expect(callsOf("sidecar_call")).toMatchObject([{ params: { standbyUrl: "http://nn2:9870" } }]));
  await waitFor(() => screen.getByText(/^Connected/));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].standbyUrl).toBe("http://nn2:9870");
});

it("shows the error of the second ResourceManager in a closed section", async () => {
  const onSaved = open({ type: "yarn", url: "http://rm1:8088", standbyUrl: "ftp://rm2:8088" });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => screen.getByText("Enter a valid address, for example resourcemanager:8088"));
  type(/^Second ResourceManager URL/, "rm2:8088");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].standbyUrl).toBe("http://rm2:8088");
});

const callsOf = (command: string) => invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

it("uses a separate tunnel for a test, and closes only this tunnel", async () => {
  open({ type: "yarn", url: "http://rm:8088", tunnel: { sshHost: "jump" } }, false);
  fireEvent.click(screen.getByText("Test connection"));
  await waitFor(() => expect(callsOf("tunnel_close")).toHaveLength(1));
  const [{ connectionId: testTunnel }] = callsOf("tunnel_open");
  expect(testTunnel).not.toBe("c1");
  expect(callsOf("tunnel_close")).toEqual([{ connectionId: testTunnel }]);
  const [call] = callsOf("sidecar_call");
  expect(call).toMatchObject({ connectionId: "c1", params: { tunnel: { sshHost: "jump", id: testTunnel } } });
  fireEvent.click(screen.getByText("Cancel"));
  expect(callsOf("tunnel_close")).toHaveLength(1);
});

it("saves the tunnel of an S3 connection and requires its endpoint", async () => {
  const onSaved = open({ s3: { region: "us-east-1", bucket: "logs" } });
  fireEvent.click(screen.getByLabelText("Enable tunneling"));
  type(/^SSH host/, "jump");
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("An SSH tunnel needs an endpoint");
  expect(onSaved).not.toHaveBeenCalled();

  type(/^Endpoint/, "http://minio:9000");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toMatchObject({ tunnel: { sshHost: "jump" }, s3: { endpoint: "http://minio:9000" } });
});

it.each([
  ["http://minio:9000", 9000],
  ["https://minio", 443],
])("tests an S3 connection through a tunnel to its endpoint %s", async (endpoint, remotePort) => {
  open({ s3: { region: "us-east-1", bucket: "logs", endpoint }, tunnel: { sshHost: "jump" } });
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText("Connected. via an SSH tunnel to jump");
  const [{ connectionId, ...target }] = callsOf("tunnel_open");
  expect(target).toEqual({ sshHost: "jump", remoteHost: "minio", remotePort });
  expect(callsOf("sidecar_call")).toEqual([expect.objectContaining({
    method: "s3.list", params: expect.objectContaining({ endpoint, tunnel: { sshHost: "jump", id: connectionId } }),
  })]);
});

it.each([
  ["ALIVE", "Connected. The master is alive."],
  ["STANDBY", "Connected. This master is in standby."],
  ["RECOVERING", "Connected. The status of the master is Recovering."],
])("tells in a test that a Spark master is %s", async (status, text) => {
  open({ type: "spark-master", url: "http://master:8080" });
  invoke.mockImplementation(async (command: string) => (command === "sidecar_call" ? { status } : undefined));
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText(text);
  expect(callsOf("sidecar_call")).toEqual([expect.objectContaining({ method: "sparkMaster.state" })]);
});

it("closes the tunnel of a test that runs when the user cancels", async () => {
  open({ type: "yarn", url: "http://rm:8088", tunnel: { sshHost: "jump" } });
  invoke.mockImplementation(() => new Promise(() => {}));
  fireEvent.click(screen.getByText("Test connection"));
  await waitFor(() => expect(callsOf("tunnel_open")).toHaveLength(1));
  fireEvent.click(screen.getByText("Cancel"));
  expect(callsOf("tunnel_close")).toEqual([{ connectionId: callsOf("tunnel_open")[0].connectionId }]);
});

it("saves an SFTP connection with only its SSH host, and tells the home folder in a test", async () => {
  const onSaved = open({ type: "sftp" });
  for (const label of [/^URL/, /^Proxy/, /tunneling/, /authentication/, /timeout/]) expect(screen.queryByLabelText(label)).toBeNull();
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("SSH host is required");
  type(/^SSH host/, " me@box ");
  invoke.mockImplementation(async (command: string) => (command === "sidecar_call" ? { path: "/home/me" } : null));
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText("Connected. The home folder is /home/me.");
  expect(invoke).toHaveBeenCalledWith("sidecar_call", { method: "sftp.home", params: { sshHost: "me@box" }, connectionId: "c1" });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toEqual({
    id: "c1", name: "Test", type: "sftp", enabled: true, authType: "none", sftp: { sshHost: "me@box" },
  });
});

it("saves a local connection with only its start folder", async () => {
  const onSaved = open({ type: "local" });
  for (const label of [/^URL/, /^SSH host/, /^Proxy/, /tunneling/, /authentication/, /timeout/]) expect(screen.queryByLabelText(label)).toBeNull();
  openFolder.mockResolvedValue("/Users/me/data");
  fireEvent.click(screen.getByText("Choose…"));
  await screen.findByDisplayValue("/Users/me/data");
  expect(openFolder).toHaveBeenCalledWith({ directory: true });
  invoke.mockImplementation(async (command: string) => (command === "sidecar_call" ? { path: "/Users/me/data" } : null));
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText("The start folder is /Users/me/data.");
  expect(invoke).toHaveBeenCalledWith("sidecar_call", { method: "local.home", params: { folder: "/Users/me/data" }, connectionId: "c1" });
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0]).toEqual({
    id: "c1", name: "Test", type: "local", enabled: true, authType: "none", local: { folder: "/Users/me/data" },
  });
});

const kafkaWithLogin = (): Connection => ({
  id: "c1", name: "Test", type: "kafka", authType: "basic", username: "u", enabled: true,
  kafka: { bootstrapServers: "old:9092", saslMechanism: "PLAIN" },
});

function editServerAndPassword() {
  fireEvent.input(screen.getByPlaceholderText("localhost:9092"), { target: { value: "new:9092" } });
  type("Password", "new-password");
  fireEvent.click(screen.getByText("Save"));
}

it("saves the new password one time before an open view contacts the new server", async () => {
  const order: string[] = [];
  const keychain = Promise.withResolvers<null>();
  invoke.mockImplementation(async (command: string, args: { params: { bootstrapServers: string } }) => {
    if (command === "ssh_hosts") return [];
    if (command === "secrets_set") {
      order.push("secrets_set");
      return keychain.promise;
    }
    if (command !== "sidecar_call") return null;
    order.push(args.params.bootstrapServers);
    return [{ name: "orders", partitions: 1, replication: 1, internal: false, underReplicated: 0 }];
  });
  setState({ connections: [kafkaWithLogin()] });
  const onClose = vi.fn();
  render(() => <>
    <KafkaView conn={state.connections[0]} tabKey="conn:c1" />
    <ConnectionDialog conn={state.connections[0]} isNew={false} onClose={onClose} />
  </>);
  await screen.findByText("orders");
  editServerAndPassword();
  fireEvent.keyDown(screen.getByPlaceholderText("localhost:9092"), { key: "Enter" });
  await waitFor(() => expect(order).toContain("secrets_set"));
  expect(state.connections[0].kafka?.bootstrapServers).toBe("old:9092");
  keychain.resolve(null);
  await waitFor(() => expect(order).toContain("new:9092"));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(order.filter((step) => step === "secrets_set")).toHaveLength(1);
  expect(order.indexOf("secrets_set")).toBeLessThan(order.indexOf("new:9092"));
});

it("does not change the connection when the keychain does not save the password", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "secrets_set") throw new Error("keychain is locked");
    return null;
  });
  setState({ connections: [{ ...kafkaWithLogin(), tunnel: { sshHost: "jump" } }] });
  const onClose = vi.fn();
  render(() => <ConnectionDialog conn={state.connections[0]} isNew={false} onClose={onClose} />);
  fireEvent.click(screen.getByLabelText("Enable connection"));
  editServerAndPassword();
  await waitFor(() => expect(messages().some((m) => m.text.includes("keychain is locked"))).toBe(true));
  expect(state.connections[0].kafka?.bootstrapServers).toBe("old:9092");
  expect(callsOf("tunnel_close")).toEqual([]);
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>("Password").value).toBe("new-password");
  await waitFor(() => expect(screen.getByText<HTMLButtonElement>("Save").disabled).toBe(false));
});

it.each([
  ["success", (test: PromiseWithResolvers<unknown>) => test.resolve({ version: "0.12.0" })],
  ["error", (test: PromiseWithResolvers<unknown>) => test.reject(new Error("no answer"))],
])("ignores the %s of a test after a change of the form", async (_, finish) => {
  open({ type: "zeppelin", url: "http://good:8080", zeppelinAnonymous: true, tunnel: { sshHost: "jump" } });
  const test = Promise.withResolvers<unknown>();
  invoke.mockImplementation((command: string) => (command === "sidecar_call" ? test.promise : Promise.resolve(null)));
  fireEvent.click(screen.getByText("Test connection"));
  await waitFor(() => expect(callsOf("sidecar_call")).toHaveLength(1));
  type(/^URL/, "http://wrong:1");
  finish(test);
  await waitFor(() => expect(screen.getByText<HTMLButtonElement>("Test connection").disabled).toBe(false));
  expect(document.querySelector(".test-result")).toBeNull();
  expect(callsOf("tunnel_close")).toEqual([{ connectionId: callsOf("tunnel_open")[0].connectionId }]);
  fireEvent.click(screen.getByText("Extended connection settings"));
  expect(screen.getByLabelText<HTMLInputElement>("Zeppelin version").value).toBe("<Detect automatically>");
});

it("saves two passwords in one step, so that a refusal changes none of them", async () => {
  const base = kafkaWithLogin();
  const conn = { ...base, kafka: { ...base.kafka!, schemaRegistryUrl: "http://registry", registryUsername: "reader" } };
  open(conn);
  for (const input of document.querySelectorAll<HTMLInputElement>("input[type=password]")) {
    fireEvent.input(input, { target: { value: "new" } });
  }
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(callsOf("secrets_set")).toEqual([{ passwords: { [conn.id]: "new", [`${conn.id}:registry`]: "new" } }]));
});

it("saves a new connection as enabled, and has no box for this", async () => {
  const onSaved = open({ type: "kafka", kafka: { bootstrapServers: "broker:9092" } });
  expect(screen.queryByLabelText("Enable connection")).toBeNull();
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(onSaved.mock.calls[0][0].enabled).toBe(true);
});

it("goes to the first field with an error after Save", async () => {
  open({ type: "kafka", kafka: { bootstrapServers: "" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Bootstrap servers are required");
  expect(document.activeElement).toBe(screen.getByPlaceholderText("localhost:9092"));
});

it("shows a missing bucket at its own field", async () => {
  open({ s3: { region: "us-east-1", bucket: "" } });
  const bucket = screen.getByLabelText("Bucket");
  fireEvent.click(screen.getByText("Save"));
  const error = await screen.findByText("Bucket is required");
  expect(error.closest(".cf-row")!.contains(bucket)).toBe(true);
  expect(document.activeElement).toBe(bucket);
});

it.each([["s3://lake/raw", true], ["lake/raw", true], ["arn:aws:s3:us-east-1:123456789012:accesspoint/lake", false]])(
  "checks that the bucket %s is a name or an ARN", async (bucket, isRefused) => {
    const onSaved = open({ s3: { region: "us-east-1", bucket } });
    fireEvent.click(screen.getByText("Save"));
    if (isRefused) await screen.findByText(/Enter only the name of the bucket/);
    else await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });
