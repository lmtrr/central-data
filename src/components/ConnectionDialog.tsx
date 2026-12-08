import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import ChevronRight from "lucide-solid/icons/chevron-right";
import type { Connection } from "../connections/types";
import { CONNECTION_TYPE_LABELS } from "../connections/types";
import { testConnection } from "../connections/test";
import { urlHostPort } from "../connections/params";
import { upsertConnection } from "../store";
import PasswordField from "./PasswordField";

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
  dataNodeUrl: string;
  zeppelinUser: string;
  zeppelinPassword: string;
  zeppelinAnonymous: boolean;
  zeppelinVersion: string;
  notifyExec: boolean;
  notifySec: string;
  hiveUri: string;
  bootstrapServers: string;
  region: string;
  bucket: string;
  endpoint: string;
}

function formFrom(conn: Connection): FormState {
  return {
    enabled: conn.enabled !== false,
    name: conn.name,
    url: conn.url ?? "",
    tunneling: conn.tunnel !== undefined,
    sshHost: conn.tunnel?.sshHost ?? "",
    basicAuth: conn.authType === "basic",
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
    dataNodeUrl: conn.dataNodeUrl ?? "",
    zeppelinUser: conn.zeppelinUser ?? "",
    zeppelinPassword: "",
    zeppelinAnonymous: conn.zeppelinAnonymous !== false,
    zeppelinVersion: conn.zeppelinVersion ?? "",
    notifyExec: conn.zeppelinNotify !== false,
    notifySec: String(conn.zeppelinNotifySec ?? 60),
    hiveUri: conn.hive?.uri ?? "",
    bootstrapServers: conn.kafka?.bootstrapServers ?? "",
    region: conn.s3?.region ?? "",
    bucket: conn.s3?.bucket ?? "",
    endpoint: conn.s3?.endpoint ?? "",
  };
}

const URL_PLACEHOLDERS: Partial<Record<Connection["type"], string>> = {
  "spark-history": "http://localhost:18080",
  zeppelin: "http://localhost:8080",
  yarn: "http://localhost:8088",
  hdfs: "http://localhost:9870",
};

export default function ConnectionDialog(props: Props) {
  const [form, setForm] = createSignal<FormState>(formFrom(props.conn));
  const [extended, setExtended] = createSignal(false);
  const [notifications, setNotifications] = createSignal(false);
  const [sshHosts, setSshHosts] = createSignal<string[]>([]);
  const [testing, setTesting] = createSignal(false);
  const [testResult, setTestResult] = createSignal<{ ok: boolean; text: string } | null>(null);
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const type = () => props.conn.type;
  const isZeppelin = () => type() === "zeppelin";
  const isSpark = () => type() === "spark-history";
  const isHdfs = () => type() === "hdfs";
  const isHadoop = () => type() === "yarn" || isHdfs();
  const isHttpService = () => isSpark() || isHadoop();
  const urlPlaceholder = () => URL_PLACEHOLDERS[type()] ?? "";

  const zeppelinAccount = () => `${props.conn.id}:zeppelin`;
  const [storedPasswords, setStoredPasswords] = createSignal({ http: false, zeppelin: false });
  const isStored = (account: string) => invoke<boolean>("secret_exists", { connectionId: account }).catch(() => false);

  onMount(() => {
    void invoke<string[]>("ssh_hosts").then(setSshHosts).catch(() => {});
  });
  onMount(async () => {
    if (props.isNew) return;
    const [http, zeppelin] = await Promise.all([isStored(props.conn.id), isStored(zeppelinAccount())]);
    setStoredPasswords({ http, zeppelin });
  });

  function patch(p: Partial<FormState>) {
    setForm({ ...form(), ...p });
    setTestResult(null);
  }

  function buildConnection(): Connection {
    const f = form();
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
      jobHistoryUrl: isSpark() && f.jobHistoryUrl.trim() ? f.jobHistoryUrl.trim() : undefined,
      hdfsUser: isHdfs() && f.hdfsUser.trim() ? f.hdfsUser.trim() : undefined,
      dataNodeUrl: isHdfs() && f.dataNodeUrl.trim() ? f.dataNodeUrl.trim() : undefined,
      zeppelinUser: isZeppelin() && !f.zeppelinAnonymous ? f.zeppelinUser.trim() : undefined,
      zeppelinAnonymous: isZeppelin() ? f.zeppelinAnonymous : undefined,
      zeppelinVersion: isZeppelin() ? f.zeppelinVersion || undefined : undefined,
      zeppelinNotify: isZeppelin() ? f.notifyExec : undefined,
      zeppelinNotifySec: isZeppelin() && f.notifySec.trim() ? Number(f.notifySec) : undefined,
      hive: type() === "hive" ? { uri: f.hiveUri.trim() } : undefined,
      kafka: type() === "kafka" ? { bootstrapServers: f.bootstrapServers.trim() } : undefined,
      s3: type() === "s3" ? { region: f.region.trim(), bucket: f.bucket.trim(), endpoint: f.endpoint.trim() || undefined } : undefined,
    };
  }

  function validate(): boolean {
    const f = form();
    const errs: Record<string, string> = {};
    if (!f.name.trim()) errs.name = "Name is required";
    if (["spark-history", "zeppelin", "yarn", "hdfs"].includes(type()) && !f.url.trim()) errs.url = "URL is required";
    if (type() === "hive" && !f.hiveUri.trim()) errs.hiveUri = "Metastore URI is required";
    if (type() === "kafka" && !f.bootstrapServers.trim()) errs.bootstrapServers = "Bootstrap servers are required";
    if (type() === "s3" && (!f.region.trim() || !f.bucket.trim())) errs.region = "Region and bucket are required";
    if (f.basicAuth && !f.username.trim()) errs.username = "User name is required";
    if (f.tunneling && !f.sshHost.trim()) errs.sshHost = "SSH host is required";
    if (f.proxyMode === "http" && !f.proxyHost.trim()) errs.proxyHost = "Proxy host is required";
    if (f.proxyMode === "http" && (!/^\d+$/.test(f.proxyPort.trim()) || Number(f.proxyPort) <= 0)) {
      errs.proxyPort = "Port must be a number";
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
    // A collapsed section hides its error, and then OK seems to do nothing.
    if (errs.notifySec) setNotifications(true);
    if (errs.timeoutSec || (isZeppelin() && (errs.username || errs.sshHost || errs.proxyHost || errs.proxyPort))) {
      setExtended(true);
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  async function onTest() {
    if (!validate()) return;
    setTesting(true);
    setTestResult(null);
    const conn = buildConnection();
    try {
      let tunnelNote = "";
      if (conn.tunnel) {
        const hp = urlHostPort(conn.url ?? "");
        if (!hp) throw new Error("Cannot parse the URL to tunnel to");
        const port = await invoke<number>("tunnel_open", {
          connectionId: conn.id,
          sshHost: conn.tunnel.sshHost,
          remoteHost: hp.host,
          remotePort: hp.port,
        });
        tunnelNote = ` via SSH tunnel 127.0.0.1:${port}`;
      }
      const f = form();
      const r = await testConnection(conn, {
        ...(f.basicAuth && f.password !== "" ? { password: f.password } : {}),
        ...(isZeppelin() && !f.zeppelinAnonymous && f.zeppelinPassword !== "" ? { zeppelinPassword: f.zeppelinPassword } : {}),
      });
      if (isZeppelin() && r.version) patch({ zeppelinVersion: r.version });
      setTestResult({ ok: true, text: r.text + tunnelNote });
    } catch (e) {
      setTestResult({ ok: false, text: String(e) });
    } finally {
      setTesting(false);
    }
  }

  async function onOk() {
    if (!validate()) return;
    const f = form();
    const conn = buildConnection();
    if (conn.tunnel?.sshHost !== props.conn.tunnel?.sshHost) {
      void invoke("tunnel_close", { connectionId: conn.id }).catch(() => {});
    }
    if (!conn.enabled && props.conn.enabled !== false) {
      void invoke("tunnel_close", { connectionId: conn.id }).catch(() => {});
    }
    upsertConnection(conn);
    // A stored password without its user name makes each later request fail.
    if (!f.basicAuth) {
      await invoke("secret_delete", { connectionId: conn.id }).catch(() => {});
    } else if (f.password !== "") {
      await invoke("secret_set", { connectionId: conn.id, password: f.password }).catch(() => {});
    }
    if (isZeppelin() && f.zeppelinAnonymous) {
      await invoke("secret_delete", { connectionId: `${conn.id}:zeppelin` }).catch(() => {});
    } else if (isZeppelin() && f.zeppelinPassword !== "") {
      await invoke("secret_set", { connectionId: `${conn.id}:zeppelin`, password: f.zeppelinPassword }).catch(() => {});
    }
    props.onSaved?.(conn);
    props.onClose();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") props.onClose();
    if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "TEXTAREA") {
      e.preventDefault();
      void onOk();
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

  return (
    <div class="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div class="modal conn-form" onKeyDown={onKeyDown}>
        <div class="modal-title">
          {props.isNew ? `New ${CONNECTION_TYPE_LABELS[type()]} Connection` : `Edit ${CONNECTION_TYPE_LABELS[type()]} Connection`}
        </div>
        <div class="modal-body">
          <datalist id="ssh-hosts">
            <For each={sshHosts()}>{(h) => <option value={h} />}</For>
          </datalist>
          <div class="cf-row">
            <span class="cf-label" />
            <span class="cf-field">
              <label class="cf-check">
                <input type="checkbox" checked={form().enabled} onChange={(e) => patch({ enabled: e.currentTarget.checked })} />
                Enable connection
              </label>
            </span>
          </div>
          <Field label="Name" error={errors().name}>
            <input value={form().name} onInput={(e) => patch({ name: e.currentTarget.value })} />
          </Field>
          <Show when={["spark-history", "zeppelin", "yarn", "hdfs"].includes(type())}>
            <Field label="URL" error={errors().url}>
              <input
                value={form().url}
                placeholder={urlPlaceholder()}
                onInput={(e) => patch({ url: e.currentTarget.value })}
              />
            </Field>
          </Show>
          <Show when={isHdfs()}>
            <Field label="HDFS user">
              <input value={form().hdfsUser} placeholder="optional" onInput={(e) => patch({ hdfsUser: e.currentTarget.value })} />
              <span class="cf-hint">The user name for file permissions. Empty uses the default web user.</span>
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
                account={zeppelinAccount()}
                owner={props.conn.name}
                disabled={form().zeppelinAnonymous}
              />
            </Field>
          </Show>
          <Show when={type() === "hive"}>
            <Field label="Metastore URI" error={errors().hiveUri}>
              <input value={form().hiveUri} placeholder="thrift://localhost:9083"
                onInput={(e) => patch({ hiveUri: e.currentTarget.value })} />
            </Field>
          </Show>
          <Show when={type() === "kafka"}>
            <Field label="Bootstrap servers" error={errors().bootstrapServers}>
              <input value={form().bootstrapServers} placeholder="localhost:9092"
                onInput={(e) => patch({ bootstrapServers: e.currentTarget.value })} />
            </Field>
          </Show>
          <Show when={type() === "s3"}>
            <Field label="Region" error={errors().region}>
              <input value={form().region} placeholder="us-east-1" onInput={(e) => patch({ region: e.currentTarget.value })} />
            </Field>
            <Field label="Bucket">
              <input value={form().bucket} onInput={(e) => patch({ bucket: e.currentTarget.value })} />
            </Field>
            <Field label="Endpoint (optional)">
              <input value={form().endpoint} placeholder="http://localhost:9000" onInput={(e) => patch({ endpoint: e.currentTarget.value })} />
            </Field>
          </Show>



          <Show when={isHttpService()}>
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
              <Field label="SSH host" error={errors().sshHost}>
                <input
                  list="ssh-hosts"
                  value={form().sshHost}
                  placeholder="user@host:port"
                  onInput={(e) => patch({ sshHost: e.currentTarget.value })}
                />
                <span class="cf-hint">Forwards the URL's host:port through SSH to a local port.</span>
              </Field>
            </Show>
          </Show>
          <Show when={isHttpService()}>
            <div class="cf-row">
              <span class="cf-label" />
              <span class="cf-field">
                <label class="cf-check">
                  <input type="checkbox" checked={form().basicAuth} onChange={(e) => patch({ basicAuth: e.currentTarget.checked })} />
                  Enable HTTP basic authentication
                </label>
              </span>
            </div>
            <Show when={form().basicAuth}>
              <Field label="User name" error={errors().username}>
                <input value={form().username} onInput={(e) => patch({ username: e.currentTarget.value })} />
              </Field>
              <Field label="Password">
                <PasswordField
                  value={form().password}
                  onInput={(password) => patch({ password })}
                  stored={storedPasswords().http}
                  account={props.conn.id}
                  owner={props.conn.name}
                />
              </Field>
            </Show>
          </Show>
          <Show when={isHttpService()}>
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
          </Show>
          <Show when={isHadoop()}>
            <Section title="Extended Connection Settings" open={extended()} onToggle={() => setExtended(!extended())}>
              <Field label="Operation timeout (s)" error={errors().timeoutSec}>
                <input value={form().timeoutSec} onInput={(e) => patch({ timeoutSec: e.currentTarget.value })} />
              </Field>
              <Show when={isHdfs()}>
                <Field label="DataNode URL">
                  <input value={form().dataNodeUrl} placeholder="http://localhost:9864"
                    onInput={(e) => patch({ dataNodeUrl: e.currentTarget.value })} />
                  <span class="cf-hint cf-hint-wrap">File content comes from a DataNode. Set this URL when the DataNode address of the cluster is not reachable from this Mac, for example with an SSH tunnel or a reverse proxy.</span>
                </Field>
              </Show>
            </Section>
          </Show>
          <Show when={isSpark()}>
            <Section title="Extended Connection Settings" open={extended()} onToggle={() => setExtended(!extended())}>
              <Field label="Operation timeout (s)" error={errors().timeoutSec}>
                <input value={form().timeoutSec} onInput={(e) => patch({ timeoutSec: e.currentTarget.value })} />
              </Field>
              <Field label="Spark Master UI URL">
                <input value={form().masterUrl} placeholder="http://localhost:8080"
                  onInput={(e) => patch({ masterUrl: e.currentTarget.value })} />
              </Field>
              <Field label="YARN NodeManager URL">
                <input value={form().nodeManagerUrl} placeholder="http://localhost:8042"
                  onInput={(e) => patch({ nodeManagerUrl: e.currentTarget.value })} />
              </Field>
              <Field label="YARN JobHistory URL">
                <input value={form().jobHistoryUrl} placeholder="http://localhost:19888"
                  onInput={(e) => patch({ jobHistoryUrl: e.currentTarget.value })} />
              </Field>
            </Section>
          </Show>
          <Show when={isZeppelin()}>
            <Section title="Extended Connection Settings" open={extended()} onToggle={() => setExtended(!extended())}>
              <Field label="Zeppelin version">
                <input value={form().zeppelinVersion || "<Detect automatically>"} readOnly class="cf-readonly" />
              </Field>
              <div class="cf-row">
                <span class="cf-label" />
                <span class="cf-field">
                  <label class="cf-check">
                    <input type="checkbox" checked={form().basicAuth} onChange={(e) => patch({ basicAuth: e.currentTarget.checked })} />
                    Enable HTTP basic authentication
                  </label>
                </span>
              </div>
              <Show when={form().basicAuth}>
                <Field label="User name" error={errors().username}>
                  <input value={form().username} onInput={(e) => patch({ username: e.currentTarget.value })} />
                </Field>
                <Field label="Password">
                  <PasswordField
                    value={form().password}
                    onInput={(password) => patch({ password })}
                    stored={storedPasswords().http}
                    account={props.conn.id}
                    owner={props.conn.name}
                  />
                </Field>
              </Show>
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
                <Field label="SSH host" error={errors().sshHost}>
                  <input
                    list="ssh-hosts"
                    value={form().sshHost}
                    placeholder="user@host:port"
                    onInput={(e) => patch({ sshHost: e.currentTarget.value })}
                  />
                  <span class="cf-hint">Forwards the URL's host:port through SSH to a local port.</span>
                </Field>
              </Show>
              <Field label="Operation timeout (s)" error={errors().timeoutSec}>
                <input value={form().timeoutSec} onInput={(e) => patch({ timeoutSec: e.currentTarget.value })} />
              </Field>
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
          <Show when={testResult()}>
            {(r) => <div class={`test-result ${r().ok ? "ok" : "err"}`}>{r().text}</div>}
          </Show>
        </div>
        <div class="modal-footer">
          <button class="test-btn" onClick={onTest} disabled={testing()}>
            {testing() ? "Testing…" : "Test connection"}
          </button>
          <span class="modal-footer-gap" />
          <button onClick={() => props.onClose()}>Cancel</button>
          <button class="primary" onClick={() => void onOk()}>OK</button>
        </div>
      </div>
    </div>
  );
}
