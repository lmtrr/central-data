import { createSignal, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { invoke } from "@tauri-apps/api/core";
import { tunnelTarget } from "../connections/params";
import { s3Provider } from "../connections/s3Providers";
import { accountsToDelete, registryAccount, secretAccounts, zeppelinAccount } from "../connections/secrets";
import { testConnection } from "../connections/test";
import { CONNECTION_TYPE_LABELS, type Connection } from "../connections/types";
import { errorText } from "../errorText";
import { reportError } from "../status";
import { setSecretsLeft, upsertConnection } from "../connections/changes";
import { CheckField, TextField } from "./connection/fields";
import { createFormState } from "./connection/formState";
import { TYPE_FIELDS } from "./connection/typeFields";
import Modal from "./Modal";
import TypeIcon from "./TypeIcon";

interface Props {
  conn: Connection;
  isNew: boolean;
  onClose: () => void;
  onSaved?: (conn: Connection) => void;
}

const closeTunnel = (connectionId: string) => void invoke("tunnel_close", { connectionId }).catch(() => {});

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

export default function ConnectionDialog(props: Props) {
  // The dialog shows one connection until it closes. The object follows the store.
  const { conn: saved, isNew } = props;
  const { type } = saved;
  const [testing, setTesting] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [testResult, setTestResult] = createSignal<{ ok: boolean; text: string } | null>(null);
  const form = createFormState(saved, isNew, () => setTestResult(null));
  let body!: HTMLDivElement;
  let testTunnelId: string | undefined;

  const title = () =>
    `${isNew ? "New" : "Edit"} ${s3Provider(saved.s3?.provider)?.label ?? CONNECTION_TYPE_LABELS[type]} connection`;

  function isValid(): boolean {
    if (form.validate()) return true;
    body.querySelector(".cf-error")?.closest(".cf-row")?.querySelector("input")?.focus();
    return false;
  }

  function closeTestTunnel() {
    if (testTunnelId) closeTunnel(testTunnelId);
  }

  function cancel() {
    if (saving()) return;
    closeTestTunnel();
    props.onClose();
  }

  /** The views of the connection can use its own tunnel now, so a test must not replace or close that one. */
  async function openTestTunnel(sshHost: string, conn: Connection): Promise<Connection> {
    const id = crypto.randomUUID();
    testTunnelId = id;
    const tested = { ...conn, tunnel: { sshHost, id } };
    const target = tunnelTarget(tested);
    if (!target) throw new Error("The address is not valid, so the app cannot open an SSH tunnel to it.");
    await invoke<number>("tunnel_open", { connectionId: id, sshHost, remoteHost: target.host, remotePort: target.port });
    return tested;
  }

  function typedPasswords(conn: Connection) {
    const f = form.values();
    return {
      ...(f.basicAuth && f.password !== "" ? { password: f.password } : {}),
      ...(type === "zeppelin" && !f.zeppelinAnonymous && f.zeppelinPassword !== "" ? { zeppelinPassword: f.zeppelinPassword } : {}),
      ...(conn.kafka?.registryUsername && f.registryPassword !== "" ? { registryPassword: f.registryPassword } : {}),
    };
  }

  async function test() {
    if (!isValid()) return;
    setTesting(true);
    setTestResult(null);
    const values = form.values();
    const isOutdated = () => form.values() !== values;
    const conn = form.connection();
    const passwords = typedPasswords(conn);
    try {
      const sshHost = conn.tunnel?.sshHost;
      const result = await testConnection(sshHost ? await openTestTunnel(sshHost, conn) : conn, passwords);
      if (isOutdated()) return;
      if (type === "zeppelin" && result.version) form.patch({ zeppelinVersion: result.version });
      setTestResult({ ok: true, text: result.text + (sshHost ? ` via an SSH tunnel to ${sshHost}` : "") });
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
    const f = form.values();
    const typed: Record<string, string> = {
      [saved.id]: f.password,
      [zeppelinAccount(saved.id)]: f.zeppelinPassword,
      [registryAccount(saved.id)]: f.registryPassword,
    };
    const passwords = Object.fromEntries(accounts.filter((a) => typed[a] !== "").map((a) => [a, typed[a]]));
    if (Object.keys(passwords).length > 0) await invoke("secrets_set", { passwords });
  }

  async function save() {
    const conn = form.connection();
    // The keychain can show a prompt, so a connection that had no login must not touch it.
    const accounts = secretAccounts(conn);
    // An open view contacts the new server when the store changes, and it must not send the old password.
    await saveTypedSecrets(accounts);
    // The saved connection follows the store, so read the old logins before the store changes.
    const unused = accountsToDelete(saved).filter((a) => !accounts.includes(a));
    const isDisabledNow = !conn.enabled && saved.enabled !== false;
    if (conn.tunnel?.sshHost !== saved.tunnel?.sshHost || isDisabledNow) closeTunnel(conn.id);
    upsertConnection({ ...conn, secretsLeft: unused.length > 0 || undefined });
    // An open view uses the old login until the store changes, so the deletion comes last.
    await deleteSecrets(conn.id, unused);
    props.onSaved?.(conn);
    props.onClose();
  }

  async function submit() {
    if (saving() || !isValid()) return;
    setSaving(true);
    try {
      await save();
    } catch (e) {
      reportError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal class="conn-form" label={title()} onClose={cancel} busy={saving()} hasChanges={form.hasChanges} onEnter={() => void submit()}>
      <div class="modal-title">
        <TypeIcon type={type} /> {title()}
      </div>
      <div class="modal-body" ref={body}>
        <Show when={!isNew}><CheckField form={form} name="enabled" label="Enable connection" /></Show>
        <TextField form={form} name="name" label="Name" autofocus />
        <Dynamic component={TYPE_FIELDS[type]} form={form} />
      </div>
      <Show when={testResult()}>
        {(result) => <div role="status" class={`test-result ${result().ok ? "ok" : "err"}`}>{result().text}</div>}
      </Show>
      <div class="modal-footer">
        <button class="test-btn" onClick={() => void test()} disabled={testing()}>
          {testing() ? "Testing…" : "Test connection"}
        </button>
        <span class="modal-footer-gap" />
        <button onClick={cancel} disabled={saving()}>Cancel</button>
        <button class="primary" onClick={() => void submit()} disabled={saving()}>Save</button>
      </div>
    </Modal>
  );
}
