import { errorText } from "../errorText";
import { accountsToDelete, registryAccount, secretAccounts, zeppelinAccount } from "../connections/secrets";
import { createSignal, For, onMount, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import ChevronRight from "lucide-solid/icons/chevron-right";
import type { Connection, SaslMechanism } from "../connections/types";
import { CONNECTION_TYPE_LABELS, SASL_MECHANISMS } from "../connections/types";
import { addressErrors, isUrl, withFullAddresses } from "../connections/serviceAddress";
import { s3Provider } from "../connections/s3Providers";
import { testConnection } from "../connections/test";
import { tunnelTarget } from "../connections/params";
import { setSecretsLeft, upsertConnection } from "../store";
import { reportError } from "../status";
import Modal from "./Modal";
import PasswordField from "./PasswordField";
import TypeIcon from "./TypeIcon";

interface Props {
  conn: Connection;
  isNew: boolean;
  onClose: () => void;
  onSaved?: (conn: Connection) => void;
}

interface FormState {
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

function formFrom(conn: Connection): FormState {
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
    proxyPort: conn.proxy?.port != null ? String(conn.proxy.port) : "",
    timeoutSec: String(conn.timeoutSec ?? 15),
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
    notifySec: String(conn.zeppelinNotifySec ?? 60),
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

const URL_PLACEHOLDERS: Partial<Record<Connection["type"], string>> = {
  "spark-history": "localhost:18080",
  zeppelin: "localhost:8080",
  "spark-master": "master:8080",
  yarn: "localhost:8088",
  flink: "localhost:8081",
  hdfs: "namenode:9870",
};

interface CredentialLabels { enable: string; user: string; password: string }

const HTTP_CREDENTIALS: CredentialLabels = {
  enable: "Enable HTTP basic authentication", user: "User name", password: "Password",
};
const AWS_CREDENTIALS: CredentialLabels = {
  enable: "Use an access key", user: "Access key ID", password: "Secret access key",
};
const CREDENTIAL_LABELS: Partial<Record<Connection["type"], CredentialLabels>> = {
  kafka: { enable: "Enable SASL authentication", user: "User name", password: "Password" },
  s3: AWS_CREDENTIALS,
  azure: { enable: "", user: "Storage account", password: "Account key or SAS token" },
  glue: AWS_CREDENTIALS,
  emr: AWS_CREDENTIALS,
};

const HTTP_URL = /^https?:\/\/[^/]/i;
// A SAS token is the query of a URL. The app saves URLs without encryption.
const URL_WITH_LOGIN = /[?#@]/;
const AZURE_ACCOUNT = /^[a-z0-9]{3,24}$/;
const AZURE_CONTAINER = /^(?=.{3,63}$)[a-z0-9]+(-[a-z0-9]+)*$|^\$(root|web|logs)$/;
const EXTENDED_FIELDS = ["timeoutSec", "masterUrl", "nodeManagerUrl", "jobHistoryUrl", "dataNodeUrl", "standbyUrl"];
const ZEPPELIN_EXTENDED_FIELDS = ["username", "sshHost", "proxyHost", "proxyPort"];
const MAX_PORT = 65535;

export default function ConnectionDialog(props: Props) {
  const savedForm = formFrom(props.conn);
  const [form, setForm] = createSignal<FormState>(savedForm);
  // A test fills in the version. That is not a change of the user.
  const typedForm = () => JSON.stringify({ ...form(), zeppelinVersion: "" });
  const formAtStart = typedForm();
  const [extended, setExtended] = createSignal(false);
  const [notifications, setNotifications] = createSignal(false);
  const [sshHosts, setSshHosts] = createSignal<string[]>([]);
  const [testing, setTesting] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [testResult, setTestResult] = createSignal<{ ok: boolean; text: string } | null>(null);
  let body!: HTMLDivElement;
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const type = () => props.conn.type;
  const isZeppelin = () => type() === "zeppelin";
  const isSpark = () => type() === "spark-history";
  const isHdfs = () => type() === "hdfs";
  const isSftp = () => type() === "sftp";
  const isLocal = () => type() === "local";
  const isAzure = () => type() === "azure";
  const isAws = () => type() === "s3" || type() === "glue" || type() === "emr";
  const hasTimeout = () => ["spark-master", "yarn", "flink", "hdfs"].includes(type());
  const credentials = () => CREDENTIAL_LABELS[type()] ?? HTTP_CREDENTIALS;
  const isHttpService = () => isSpark() || hasTimeout();
  const provider = () => s3Provider(props.conn.s3?.provider);
  const endpointHelp = () => {
    const { endpointExample: example, hint } = provider() ?? {};
    if (hint) return { example, hint };
    if (type() === "glue") return { example: "https://glue.us-east-1.amazonaws.com", hint: "Only for a private address of Glue." };
    if (type() === "emr") return { example: "https://elasticmapreduce.us-east-1.amazonaws.com", hint: "Only for a private address of EMR." };
    return { example: "http://localhost:9000", hint: "The address of an S3-compatible server, for example Ceph." };
  };
  const title = () => `${props.isNew ? "New" : "Edit"} ${provider()?.label ?? CONNECTION_TYPE_LABELS[type()]} connection`;
  const urlPlaceholder = () => URL_PLACEHOLDERS[type()] ?? "";

  const [storedPasswords, setStoredPasswords] = createSignal({ http: false, zeppelin: false, registry: false });
  const isStored = (account: string) => invoke<boolean>("secret_exists", { connectionId: account }).catch(() => false);

  onMount(() => {
    void invoke<string[]>("ssh_hosts").then(setSshHosts).catch(() => {});
  });
  onMount(async () => {
    if (props.isNew) return;
    const { id } = props.conn;
    const [http, zeppelin, registry] = await Promise.all([id, zeppelinAccount(id), registryAccount(id)]
      .map(async (account) => secretAccounts(props.conn).includes(account) && isStored(account)));
    setStoredPasswords({ http, zeppelin, registry });
  });

  function patch(p: Partial<FormState>) {
    setForm({ ...form(), ...p });
    setTestResult(null);
  }

  async function chooseStartFolder() {
    try {
      const folder = await open({ directory: true });
      if (folder !== null) patch({ startFolder: folder });
    } catch (e) {
      reportError(e);
    }
  }

  function connectionWithoutLogin(f: FormState): Connection {
    const { id, groupId } = props.conn;
    return { id, groupId, type: type(), name: f.name.trim(), enabled: f.enabled, authType: "none" };
  }

  function buildConnection(): Connection {
    const f = withFullAddresses(type(), form(), savedForm);
    if (isSftp()) return { ...connectionWithoutLogin(f), sftp: { sshHost: f.sshHost.trim() } };
    if (isLocal()) {
      const folder = f.startFolder.trim();
      return { ...connectionWithoutLogin(f), local: folder ? { folder } : undefined };
    }
    const aws = {
      region: f.region.trim(),
      endpoint: f.endpoint.trim() || undefined,
      profile: f.basicAuth ? undefined : f.awsProfile.trim() || undefined,
    };
    const registryUrl = f.registryUrl.trim();
    const port = f.proxyPort.trim() ? Number(f.proxyPort) : undefined;
    return {
      ...props.conn,
      name: f.name.trim(),
      url: f.url.trim() || undefined,
      enabled: f.enabled,
      authType: f.basicAuth ? "basic" : "none",
      username: f.basicAuth ? f.username.trim() : undefined,
      tunnel: f.tunneling && f.sshHost.trim() ? { sshHost: f.sshHost.trim() } : undefined,
      proxy: f.proxyMode === "none"
        ? undefined
        : { mode: f.proxyMode, host: f.proxyHost.trim() || undefined, port },
      timeoutSec: f.timeoutSec.trim() ? Number(f.timeoutSec) : undefined,
      masterUrl: isSpark() && f.masterUrl.trim() ? f.masterUrl.trim() : undefined,
      nodeManagerUrl: isSpark() && f.nodeManagerUrl.trim() ? f.nodeManagerUrl.trim() : undefined,
      jobHistoryUrl: (isSpark() || type() === "yarn") && f.jobHistoryUrl.trim() ? f.jobHistoryUrl.trim() : undefined,
      hdfsUser: isHdfs() && f.hdfsUser.trim() ? f.hdfsUser.trim() : undefined,
      yarnUser: type() === "yarn" && f.yarnUser.trim() ? f.yarnUser.trim() : undefined,
      dataNodeUrl: isHdfs() && f.dataNodeUrl.trim() ? f.dataNodeUrl.trim() : undefined,
      standbyUrl: (isHdfs() || type() === "yarn") && f.standbyUrl.trim() ? f.standbyUrl.trim() : undefined,
      zeppelinUser: isZeppelin() && !f.zeppelinAnonymous ? f.zeppelinUser.trim() : undefined,
      zeppelinAnonymous: isZeppelin() ? f.zeppelinAnonymous : undefined,
      zeppelinVersion: isZeppelin() ? f.zeppelinVersion || undefined : undefined,
      zeppelinNotify: isZeppelin() ? f.notifyExec : undefined,
      zeppelinNotifySec: isZeppelin() && f.notifySec.trim() ? Number(f.notifySec) : undefined,
      hive: type() === "hive" ? { uri: f.hiveUri.trim() } : undefined,
      kafka: type() === "kafka" ? {
        bootstrapServers: f.bootstrapServers.trim(),
        tls: f.kafkaTls || undefined,
        saslMechanism: f.basicAuth ? f.saslMechanism : undefined,
        schemaRegistryUrl: registryUrl || undefined,
        registryUsername: (registryUrl && f.registryUsername.trim()) || undefined,
      } : undefined,
      glue: type() === "glue" ? aws : undefined,
      emr: type() === "emr" ? aws : undefined,
      s3: type() === "s3" ? { ...aws, bucket: f.bucket.trim(), provider: props.conn.s3?.provider } : undefined,
      azure: isAzure() ? { container: f.container.trim(), endpoint: f.endpoint.trim() || undefined } : undefined,
    };
  }

  function endpointError(text: string): string | undefined {
    if (!text) return undefined;
    if (!HTTP_URL.test(text)) return "The URL must start with http:// or https://";
    return isUrl(text) ? undefined : "Enter a valid URL, for example http://host:8080";
  }

  function validate(): boolean {
    const f = form();
    const errs: Record<string, string> = { ...addressErrors(type(), f) };
    if (!f.name.trim()) errs.name = "Name is required";
    const invalidEndpoint = endpointError(f.endpoint.trim());
    if (invalidEndpoint) errs.endpoint = invalidEndpoint;
    if (URL_PLACEHOLDERS[type()] !== undefined && !f.url.trim()) errs.url = "URL is required";
    if (type() === "hive" && !f.hiveUri.trim()) errs.hiveUri = "Metastore URI is required";
    if (type() === "kafka" && !f.bootstrapServers.trim()) errs.bootstrapServers = "Bootstrap servers are required";
    if (isAws() && !f.region.trim()) errs.region = "Region is required";
    if (type() === "s3" && !f.bucket.trim()) errs.bucket = "Bucket is required";
    if (type() === "s3" && f.bucket.includes("/") && !f.bucket.trim().startsWith("arn:")) {
      errs.bucket = "Enter only the name of the bucket, for example lake. Do not enter a URL or a folder.";
    }
    // A pasted SAS URL has a secret, so the messages do not repeat the value.
    if (isAzure() && !AZURE_CONTAINER.test(f.container.trim())) {
      errs.container = "The container must have 3 to 63 lowercase letters, digits and single hyphens, or be $root, $web or $logs. Do not enter a URL.";
    }
    if (isAzure() && !f.container.trim()) errs.container = "Container is required";
    if (isAzure() && !AZURE_ACCOUNT.test(f.username.trim())) {
      errs.username = "The storage account must have 3 to 24 lowercase letters and digits. Do not enter a URL.";
    }
    if (isAzure() && URL_WITH_LOGIN.test(f.endpoint)) {
      errs.endpoint = "The endpoint cannot contain a SAS token or a login. Enter the SAS token in its own field.";
    }
    if (type() === "s3" && f.tunneling && !f.endpoint.trim()) errs.endpoint = "An SSH tunnel needs an endpoint";
    if (provider() && !f.endpoint.trim()) errs.endpoint = "Endpoint is required";
    if (f.basicAuth && !f.username.trim()) errs.username = `${credentials().user} is required`;
    if ((f.tunneling || isSftp()) && !f.sshHost.trim()) errs.sshHost = "SSH host is required";
    if (f.proxyMode === "http" && !f.proxyHost.trim()) errs.proxyHost = "Proxy host is required";
    if (f.proxyMode === "http" && (!/^\d+$/.test(f.proxyPort.trim()) || Number(f.proxyPort) <= 0 || Number(f.proxyPort) > MAX_PORT)) {
      errs.proxyPort = `Port must be a number from 1 to ${MAX_PORT}`;
    }
    if (f.timeoutSec.trim() && (!/^\d+$/.test(f.timeoutSec.trim()) || Number(f.timeoutSec) <= 0)) {
      errs.timeoutSec = "Timeout must be a positive number";
    }
    if (isZeppelin() && !f.zeppelinAnonymous && !f.zeppelinUser.trim()) {
      errs.zeppelinUser = "User name is required when not anonymous";
    }
    if (isZeppelin() && f.notifySec.trim() && !/^\d+$/.test(f.notifySec.trim())) {
      errs.notifySec = "Threshold must be a number";
    }
    // A collapsed section hides its error, and then Save seems to do nothing.
    if (errs.notifySec) setNotifications(true);
    const extendedFields = isZeppelin() ? [...EXTENDED_FIELDS, ...ZEPPELIN_EXTENDED_FIELDS] : EXTENDED_FIELDS;
    if (extendedFields.some((field) => errs[field])) setExtended(true);
    setErrors(errs);
    focusFirstError();
    return Object.keys(errs).length === 0;
  }

  function focusFirstError() {
    body.querySelector(".cf-error")?.closest(".cf-row")?.querySelector("input")?.focus();
  }

  let testTunnelId: string | undefined;
  const closeTunnel = (connectionId: string) => void invoke("tunnel_close", { connectionId }).catch(() => {});

  function closeTestTunnel() {
    if (testTunnelId) closeTunnel(testTunnelId);
  }

  function cancel() {
    if (saving()) return;
    closeTestTunnel();
    props.onClose();
  }

  async function onTest() {
    if (!validate()) return;
    setTesting(true);
    setTestResult(null);
    const f = form();
    const isOutdated = () => form() !== f;
    const conn = buildConnection();
    try {
      let tunnelNote = "";
      if (conn.tunnel) {
        // The views of the connection can use its own tunnel now, so a test must not replace or close that one.
        testTunnelId = crypto.randomUUID();
        conn.tunnel = { ...conn.tunnel, id: testTunnelId };
        const hp = tunnelTarget(conn);
        if (!hp) throw new Error("Cannot parse the URL to tunnel to");
        await invoke<number>("tunnel_open", {
          connectionId: testTunnelId,
          sshHost: conn.tunnel.sshHost,
          remoteHost: hp.host,
          remotePort: hp.port,
        });
        tunnelNote = ` via an SSH tunnel to ${conn.tunnel.sshHost}`;
      }
      const r = await testConnection(conn, {
        ...(f.basicAuth && f.password !== "" ? { password: f.password } : {}),
        ...(isZeppelin() && !f.zeppelinAnonymous && f.zeppelinPassword !== "" ? { zeppelinPassword: f.zeppelinPassword } : {}),
        ...(conn.kafka?.registryUsername && f.registryPassword !== "" ? { registryPassword: f.registryPassword } : {}),
      });
      if (isOutdated()) return;
      if (isZeppelin() && r.version) patch({ zeppelinVersion: r.version });
      setTestResult({ ok: true, text: r.text + tunnelNote });
    } catch (e) {
      if (!isOutdated()) setTestResult({ ok: false, text: errorText(e) });
    } finally {
      setTesting(false);
      // After a cancel, a request of the test can open its tunnel again.
      closeTestTunnel();
      testTunnelId = undefined;
    }
  }

  async function saveTypedSecrets(accounts: string[]) {
    const { id } = props.conn;
    const f = form();
    const typed: Record<string, string> = {
      [id]: f.password,
      [zeppelinAccount(id)]: f.zeppelinPassword,
      [registryAccount(id)]: f.registryPassword,
    };
    const passwords = Object.fromEntries(accounts.filter((a) => typed[a] !== "").map((a) => [a, typed[a]]));
    if (Object.keys(passwords).length > 0) await invoke("secrets_set", { passwords });
  }

  async function deleteSecrets(id: string, accounts: string[]) {
    if (accounts.length === 0) return;
    try {
      for (const account of accounts) await invoke("secret_delete", { connectionId: account });
      setSecretsLeft(id, undefined);
    } catch (e) {
      setSecretsLeft(id, true);
      reportError(e);
    }
  }

  async function save() {
    const conn = buildConnection();
    // The keychain can show a prompt, so a connection that had no login must not touch it.
    const accounts = secretAccounts(conn);
    // An open view contacts the new server when the store changes, and it must not send the old password.
    await saveTypedSecrets(accounts);
    // The props follow the store, so read the old logins before the store changes.
    const unused = accountsToDelete(props.conn).filter((a) => !accounts.includes(a));
    if (conn.tunnel?.sshHost !== props.conn.tunnel?.sshHost || (!conn.enabled && props.conn.enabled !== false)) closeTunnel(conn.id);
    upsertConnection({ ...conn, secretsLeft: unused.length > 0 || undefined });
    // An open view uses the old login until the store changes, so the deletion comes last.
    await deleteSecrets(conn.id, unused);
    props.onSaved?.(conn);
    props.onClose();
  }

  async function onOk() {
    if (saving() || !validate()) return;
    setSaving(true);
    try {
      await save();
    } catch (e) {
      reportError(e);
    } finally {
      setSaving(false);
    }
  }

  function Field(props: { label: string; error?: string; children: unknown }) {
    return (
      <label class="cf-row">
        <span class="cf-label">{props.label}</span>
        <span class="cf-field">
          {props.children as never}
          <Show when={props.error}><span class="cf-error">{props.error}</span></Show>
        </span>
      </label>
    );
  }

  function Section(props: { title: string; open: boolean; onToggle: () => void; children: unknown }) {
    return (
      <div class="cf-section">
        <button type="button" class={`cf-section-head ${props.open ? "open" : ""}`} onClick={props.onToggle}>
          <ChevronRight size={13} class="cf-section-arrow" />
          <span>{props.title}</span>
          <span class="cf-rule" />
        </button>
        <Show when={props.open}><div class="cf-section-body">{props.children as never}</div></Show>
      </div>
    );
  }

  function SshHostField(props: { hint: string }) {
    return (
      <Field label="SSH host" error={errors().sshHost}>
        <input
          list="ssh-hosts"
          value={form().sshHost}
          placeholder="user@host:port"
          onInput={(e) => patch({ sshHost: e.currentTarget.value })}
        />
        <span class="cf-hint cf-hint-wrap">{props.hint}</span>
      </Field>
    );
  }

  function TunnelFields() {
    return (
      <>
        <div class="cf-row">
          <span class="cf-label" />
          <span class="cf-field">
            <label class="cf-check">
              <input type="checkbox" checked={form().tunneling} onChange={(e) => patch({ tunneling: e.currentTarget.checked })} />
              Enable tunneling
            </label>
          </span>
        </div>
        <Show when={form().tunneling}>
          <SshHostField hint="Forwards the host:port of the server through SSH to a local port." />
        </Show>
      </>
    );
  }

  function UserField() {
    return (
      <Field label={credentials().user} error={errors().username}>
        <input value={form().username} onInput={(e) => patch({ username: e.currentTarget.value })} />
      </Field>
    );
  }

  function LoginPasswordField() {
    return (
      <Field label={credentials().password}>
        <PasswordField
          value={form().password}
          onInput={(password) => patch({ password })}
          stored={storedPasswords().http}
          account={props.conn.id}
          owner={props.conn.name}
        />
      </Field>
    );
  }

  function BasicAuthFields() {
    return (
      <>
        <div class="cf-row">
          <span class="cf-label" />
          <span class="cf-field">
            <label class="cf-check">
              <input type="checkbox" checked={form().basicAuth} onChange={(e) => patch({ basicAuth: e.currentTarget.checked })} />
              {credentials().enable}
            </label>
          </span>
        </div>
        <Show when={form().basicAuth}>
          <UserField />
          <LoginPasswordField />
        </Show>
      </>
    );
  }

  function ProxyFields() {
    return (
      <>
        <Field label="Proxy">
          <select value={form().proxyMode} onChange={(e) => patch({ proxyMode: e.currentTarget.value as "none" | "system" | "http" })}>
            <option value="none">Disabled</option>
            <option value="system">System</option>
            <option value="http">HTTP</option>
          </select>
        </Field>
        <Show when={form().proxyMode === "http"}>
          <Field label="Proxy host" error={errors().proxyHost}>
            <input value={form().proxyHost} onInput={(e) => patch({ proxyHost: e.currentTarget.value })} />
          </Field>
          <Field label="Port" error={errors().proxyPort}>
            <input value={form().proxyPort} placeholder="8080" onInput={(e) => patch({ proxyPort: e.currentTarget.value })} />
          </Field>
        </Show>
      </>
    );
  }

  function TimeoutField() {
    return (
      <Field label="Operation timeout (s)" error={errors().timeoutSec}>
        <input value={form().timeoutSec} onInput={(e) => patch({ timeoutSec: e.currentTarget.value })} />
      </Field>
    );
  }

  function StandbyField(field: { server: string; example: string }) {
    return (
      <Field label={`Second ${field.server} URL`} error={errors().standbyUrl}>
        <input value={form().standbyUrl} placeholder={field.example}
          onInput={(e) => patch({ standbyUrl: e.currentTarget.value })} />
        <span class="cf-hint cf-hint-wrap">For a cluster with two {field.server}s. The app uses the active one.</span>
      </Field>
    );
  }

  return (
    <Modal class="conn-form" label={title()} onClose={cancel} busy={saving()}
      hasChanges={() => typedForm() !== formAtStart} onEnter={() => void onOk()}>
      <div class="modal-title">
        <TypeIcon type={type()} /> {title()}
      </div>
      <div class="modal-body" ref={body}>
        <datalist id="ssh-hosts">
          <For each={sshHosts()}>{(h) => <option value={h} />}</For>
        </datalist>
        <Show when={!props.isNew}>
          <div class="cf-row">
            <span class="cf-label" />
            <span class="cf-field">
              <label class="cf-check">
                <input type="checkbox" checked={form().enabled} onChange={(e) => patch({ enabled: e.currentTarget.checked })} />
                Enable connection
              </label>
            </span>
          </div>
        </Show>
        <Field label="Name" error={errors().name}>
          <input autofocus value={form().name} onInput={(e) => patch({ name: e.currentTarget.value })} />
        </Field>
        <Show when={URL_PLACEHOLDERS[type()] !== undefined}>
          <Field label="URL" error={errors().url}>
            <input
              value={form().url}
              placeholder={urlPlaceholder()}
              onInput={(e) => patch({ url: e.currentTarget.value })}
            />
            <Show when={isHdfs()}>
              <span class="cf-hint cf-hint-wrap">The default is http. For https, start the address with https://. Port 9871 uses https without it.</span>
            </Show>
          </Field>
        </Show>
        <Show when={isSftp()}>
          <SshHostField hint="The app uses the SSH keys, the SSH agent and ~/.ssh/config of this Mac. It cannot ask for a password." />
        </Show>
        <Show when={isLocal()}>
          <Field label="Start folder (optional)">
            <div class="cf-inline">
              <input value={form().startFolder} placeholder="~" onInput={(e) => patch({ startFolder: e.currentTarget.value })} />
              <button type="button" onClick={() => void chooseStartFolder()}>Choose…</button>
            </div>
            <span class="cf-hint">Empty uses your home folder.</span>
          </Field>
        </Show>
        <Show when={isHdfs()}>
          <Field label="HDFS user (optional)">
            <input value={form().hdfsUser} onInput={(e) => patch({ hdfsUser: e.currentTarget.value })} />
            <span class="cf-hint">The user name for file permissions. Empty uses the default web user.</span>
          </Field>
        </Show>
        <Show when={type() === "yarn"}>
          <Field label="YARN user (optional)">
            <input value={form().yarnUser} onInput={(e) => patch({ yarnUser: e.currentTarget.value })} />
            <span class="cf-hint cf-hint-wrap">The user name that stops and moves applications. A cluster without a login refuses these changes if it is empty.</span>
          </Field>
        </Show>
        <Show when={isZeppelin()}>
          <Field label="User name" error={errors().zeppelinUser}>
            <div class="cf-inline">
              <input
                disabled={form().zeppelinAnonymous}
                value={form().zeppelinUser}
                onInput={(e) => patch({ zeppelinUser: e.currentTarget.value })}
              />
              <label class="cf-check">
                <input
                  type="checkbox"
                  checked={form().zeppelinAnonymous}
                  onChange={(e) => patch({ zeppelinAnonymous: e.currentTarget.checked })}
                />
                Log in as anonymous
              </label>
            </div>
          </Field>
          <Field label="Password">
            <PasswordField
              value={form().zeppelinPassword}
              onInput={(zeppelinPassword) => patch({ zeppelinPassword })}
              stored={storedPasswords().zeppelin && !form().zeppelinAnonymous}
              account={zeppelinAccount(props.conn.id)}
              owner={props.conn.name}
              disabled={form().zeppelinAnonymous}
            />
          </Field>
        </Show>
        <Show when={type() === "hive"}>
          <Field label="Metastore URI" error={errors().hiveUri}>
            <input value={form().hiveUri} placeholder="localhost:9083"
              onInput={(e) => patch({ hiveUri: e.currentTarget.value })} />
          </Field>
        </Show>
        <Show when={type() === "kafka"}>
          <Field label="Bootstrap servers" error={errors().bootstrapServers}>
            <input value={form().bootstrapServers} placeholder="localhost:9092"
              onInput={(e) => patch({ bootstrapServers: e.currentTarget.value })} />
          </Field>
          <div class="cf-row">
            <span class="cf-label" />
            <span class="cf-field">
              <label class="cf-check">
                <input type="checkbox" checked={form().kafkaTls} onChange={(e) => patch({ kafkaTls: e.currentTarget.checked })} />
                Use TLS
              </label>
            </span>
          </div>
          <BasicAuthFields />
          <Show when={form().basicAuth}>
            <Field label="SASL mechanism">
              <select value={form().saslMechanism} onChange={(e) => patch({ saslMechanism: e.currentTarget.value as SaslMechanism })}>
                <For each={SASL_MECHANISMS}>{(m) => <option value={m}>{m}</option>}</For>
              </select>
            </Field>
          </Show>
          <Field label="Schema registry URL (optional)" error={errors().registryUrl}>
            <input value={form().registryUrl} placeholder="localhost:8081"
              onInput={(e) => patch({ registryUrl: e.currentTarget.value })} />
            <span class="cf-hint">Decodes Avro, Protobuf and JSON Schema messages.</span>
          </Field>
          <Show when={form().registryUrl.trim()}>
            <Field label="Registry user (optional)">
              <input value={form().registryUsername} onInput={(e) => patch({ registryUsername: e.currentTarget.value })} />
            </Field>
            <Show when={form().registryUsername.trim()}>
              <Field label="Registry password">
                <PasswordField
                  value={form().registryPassword}
                  onInput={(registryPassword) => patch({ registryPassword })}
                  stored={storedPasswords().registry}
                  account={registryAccount(props.conn.id)}
                  owner={props.conn.name}
                />
              </Field>
            </Show>
          </Show>
        </Show>
        <Show when={isAws()}>
          <Field label="Region" error={errors().region}>
            <input value={form().region} placeholder="us-east-1" onInput={(e) => patch({ region: e.currentTarget.value })} />
          </Field>
          <Show when={type() === "s3"}>
            <Field label="Bucket" error={errors().bucket}>
              <input value={form().bucket} onInput={(e) => patch({ bucket: e.currentTarget.value })} />
            </Field>
          </Show>
          <Field label={provider() ? "Endpoint" : "Endpoint (optional)"} error={errors().endpoint}>
            <input value={form().endpoint} placeholder={endpointHelp().example} onInput={(e) => patch({ endpoint: e.currentTarget.value })} />
            <span class="cf-hint">{endpointHelp().hint}</span>
          </Field>
          <Show when={type() === "s3"}><TunnelFields /></Show>
          <BasicAuthFields />
          <Show when={!form().basicAuth && !provider()}>
            <Field label="AWS profile (optional)">
              <input value={form().awsProfile} placeholder="default" onInput={(e) => patch({ awsProfile: e.currentTarget.value })} />
              <span class="cf-hint cf-hint-wrap">A profile of ~/.aws/config or ~/.aws/credentials, SSO profiles included. Without a name, the app uses the default AWS login of this Mac.</span>
            </Field>
          </Show>
          <ProxyFields />
        </Show>
        <Show when={isAzure()}>
          <UserField />
          <Field label="Container" error={errors().container}>
            <input value={form().container} onInput={(e) => patch({ container: e.currentTarget.value })} />
          </Field>
          <LoginPasswordField />
          <Field label="Endpoint (optional)" error={errors().endpoint}>
            <input value={form().endpoint} placeholder="https://account.blob.core.windows.net"
              onInput={(e) => patch({ endpoint: e.currentTarget.value })} />
            <span class="cf-hint cf-hint-wrap">Only for a national cloud or for Azurite, for example http://127.0.0.1:10000/devstoreaccount1.</span>
          </Field>
          <ProxyFields />
        </Show>
        <Show when={isHttpService()}>
          <TunnelFields />
          <BasicAuthFields />
          <ProxyFields />
        </Show>
        <Show when={hasTimeout()}>
          <Section title="Extended connection settings" open={extended()} onToggle={() => setExtended(!extended())}>
            <TimeoutField />
            <Show when={isHdfs()}>
              <StandbyField server="NameNode" example="namenode2:9870" />
              <Field label="DataNode URL" error={errors().dataNodeUrl}>
                <input value={form().dataNodeUrl} placeholder="datanode:9864"
                  onInput={(e) => patch({ dataNodeUrl: e.currentTarget.value })} />
                <span class="cf-hint cf-hint-wrap">File content comes from a DataNode. Set this URL when the DataNode address of the cluster is not reachable from this Mac, for example with an SSH tunnel or a reverse proxy.</span>
              </Field>
            </Show>
            <Show when={type() === "yarn"}>
              <StandbyField server="ResourceManager" example="resourcemanager2:8088" />
              <Field label="JobHistory URL" error={errors().jobHistoryUrl}>
                <input value={form().jobHistoryUrl} placeholder="localhost:19888"
                  onInput={(e) => patch({ jobHistoryUrl: e.currentTarget.value })} />
                <span class="cf-hint cf-hint-wrap">YARN can move the logs of a finished application to the JobHistory server.</span>
              </Field>
            </Show>
          </Section>
        </Show>
        <Show when={isSpark()}>
          <Section title="Extended connection settings" open={extended()} onToggle={() => setExtended(!extended())}>
            <TimeoutField />
            <Field label="Spark master URL" error={errors().masterUrl}>
              <input value={form().masterUrl} placeholder="localhost:8080"
                onInput={(e) => patch({ masterUrl: e.currentTarget.value })} />
            </Field>
            <Field label="YARN NodeManager URL" error={errors().nodeManagerUrl}>
              <input value={form().nodeManagerUrl} placeholder="localhost:8042"
                onInput={(e) => patch({ nodeManagerUrl: e.currentTarget.value })} />
            </Field>
            <Field label="YARN JobHistory URL" error={errors().jobHistoryUrl}>
              <input value={form().jobHistoryUrl} placeholder="localhost:19888"
                onInput={(e) => patch({ jobHistoryUrl: e.currentTarget.value })} />
            </Field>
          </Section>
        </Show>
        <Show when={isZeppelin()}>
          <Section title="Extended connection settings" open={extended()} onToggle={() => setExtended(!extended())}>
            <Field label="Zeppelin version">
              <input value={form().zeppelinVersion || "<Detect automatically>"} readOnly class="cf-readonly" />
            </Field>
            <BasicAuthFields />
            <ProxyFields />
            <TunnelFields />
            <TimeoutField />
          </Section>
          <Section title="Notifications" open={notifications()} onToggle={() => setNotifications(!notifications())}>
            <div class="cf-row">
              <span class="cf-label" />
              <span class="cf-field">
                <label class="cf-check">
                  <input type="checkbox" checked={form().notifyExec} onChange={(e) => patch({ notifyExec: e.currentTarget.checked })} />
                  Enable paragraph execution notification
                </label>
              </span>
            </div>
            <Field label="Notify if the execution time exceeds (s)" error={errors().notifySec}>
              <input value={form().notifySec} onInput={(e) => patch({ notifySec: e.currentTarget.value })} />
            </Field>
          </Section>
        </Show>
      </div>
      <Show when={testResult()}>
        {(r) => <div role="status" class={`test-result ${r().ok ? "ok" : "err"}`}>{r().text}</div>}
      </Show>
      <div class="modal-footer">
        <button class="test-btn" onClick={onTest} disabled={testing()}>
          {testing() ? "Testing…" : "Test connection"}
        </button>
        <span class="modal-footer-gap" />
        <button onClick={cancel} disabled={saving()}>Cancel</button>
        <button class="primary" onClick={() => void onOk()} disabled={saving()}>Save</button>
      </div>
    </Modal>
  );
}
