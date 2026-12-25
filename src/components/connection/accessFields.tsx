import { createSignal, For, onMount, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { credentialLabels, type ConnectionForm } from "../../connections/form";
import PasswordField from "../PasswordField";
import { CheckField, Field, TextField } from "./fields";
import type { FormState } from "./formState";

export interface FieldsProps { form: FormState }

const SSH_HOST_LIST = "ssh-hosts";

export function SshHostField(props: FieldsProps & { hint: string }) {
  const [hosts, setHosts] = createSignal<string[]>([]);
  onMount(() => {
    void invoke<string[]>("ssh_hosts").then(setHosts).catch(() => {});
  });
  return (
    <Field label="SSH host" error={props.form.errors().sshHost}>
      <input
        list={SSH_HOST_LIST}
        value={props.form.values().sshHost}
        placeholder="user@host:port"
        onInput={(e) => props.form.patch({ sshHost: e.currentTarget.value })}
      />
      <datalist id={SSH_HOST_LIST}>
        <For each={hosts()}>{(host) => <option value={host} />}</For>
      </datalist>
      <span class="cf-hint cf-hint-wrap">{props.hint}</span>
    </Field>
  );
}

export function TunnelFields(props: FieldsProps) {
  return (
    <>
      <CheckField form={props.form} name="tunneling" label="Enable tunneling" />
      <Show when={props.form.values().tunneling}>
        <SshHostField form={props.form} hint="Forwards the host:port of the server through SSH to a local port." />
      </Show>
    </>
  );
}

export function UserField(props: FieldsProps) {
  return <TextField form={props.form} name="username" label={credentialLabels(props.form.conn.type).user} />;
}

export function LoginPasswordField(props: FieldsProps) {
  return (
    <Field label={credentialLabels(props.form.conn.type).password}>
      <PasswordField
        value={props.form.values().password}
        onInput={(password) => props.form.patch({ password })}
        stored={props.form.storedPasswords().http}
        account={props.form.conn.id}
        owner={props.form.conn.name}
      />
    </Field>
  );
}

export function LoginFields(props: FieldsProps) {
  return (
    <>
      <CheckField form={props.form} name="basicAuth" label={credentialLabels(props.form.conn.type).enable} />
      <Show when={props.form.values().basicAuth}>
        <UserField form={props.form} />
        <LoginPasswordField form={props.form} />
      </Show>
    </>
  );
}

export function ProxyFields(props: FieldsProps) {
  return (
    <>
      <Field label="Proxy">
        <select value={props.form.values().proxyMode}
          onChange={(e) => props.form.patch({ proxyMode: e.currentTarget.value as ConnectionForm["proxyMode"] })}>
          <option value="none">Disabled</option>
          <option value="system">System</option>
          <option value="http">HTTP</option>
        </select>
      </Field>
      <Show when={props.form.values().proxyMode === "http"}>
        <TextField form={props.form} name="proxyHost" label="Proxy host" />
        <TextField form={props.form} name="proxyPort" label="Port" placeholder="8080" />
      </Show>
    </>
  );
}

/** The access to a server with a web address. */
export function HttpAccessFields(props: FieldsProps) {
  return (
    <>
      <TunnelFields form={props.form} />
      <LoginFields form={props.form} />
      <ProxyFields form={props.form} />
    </>
  );
}
