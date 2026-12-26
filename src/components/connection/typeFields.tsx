import { For, Show, type Component, type JSX } from "solid-js";
import { open } from "@tauri-apps/plugin-dialog";
import { s3Provider } from "../../connections/s3Providers";
import { registryAccount, zeppelinAccount } from "../../connections/secrets";
import { SASL_MECHANISMS, type ConnectionType, type SaslMechanism } from "../../connections/types";
import { reportError } from "../../status";
import PasswordField from "../PasswordField";
import {
  HttpAccessFields, LoginFields, LoginPasswordField, ProxyFields, SshHostField, TunnelFields, UserField, type FieldsProps,
} from "./accessFields";
import { CheckBox, CheckField, Field, Section, TextField, TextInput } from "./fields";

function ExtendedSection(props: FieldsProps & { children?: JSX.Element }) {
  return (
    <Section form={props.form} name="extended" title="Extended connection settings">
      <TextField form={props.form} name="timeoutSec" label="Operation timeout (s)" />
      {props.children}
    </Section>
  );
}

function StandbyField(props: FieldsProps & { server: string; example: string }) {
  return (
    <TextField form={props.form} name="standbyUrl" label={`Second ${props.server} URL`} placeholder={props.example} wrap
      hint={`For a cluster with two ${props.server}s. The app uses the active one.`} />
  );
}

const SparkHistoryFields = (props: FieldsProps) => (
  <>
    <TextField form={props.form} name="url" label="URL" placeholder="localhost:18080" />
    <HttpAccessFields form={props.form} />
    <ExtendedSection form={props.form}>
      <TextField form={props.form} name="masterUrl" label="Spark master URL" placeholder="localhost:8080" />
      <TextField form={props.form} name="nodeManagerUrl" label="YARN NodeManager URL" placeholder="localhost:8042" />
      <TextField form={props.form} name="jobHistoryUrl" label="YARN JobHistory URL" placeholder="localhost:19888" />
    </ExtendedSection>
  </>
);

const SparkMasterFields = (props: FieldsProps) => (
  <>
    <TextField form={props.form} name="url" label="URL" placeholder="master:8080" />
    <HttpAccessFields form={props.form} />
    <ExtendedSection form={props.form} />
  </>
);

const FlinkFields = (props: FieldsProps) => (
  <>
    <TextField form={props.form} name="url" label="URL" placeholder="localhost:8081" />
    <HttpAccessFields form={props.form} />
    <ExtendedSection form={props.form} />
  </>
);

const YarnFields = (props: FieldsProps) => (
  <>
    <TextField form={props.form} name="url" label="URL" placeholder="localhost:8088" />
    <TextField form={props.form} name="yarnUser" label="YARN user (optional)" wrap
      hint="The user name for the cluster. A cluster without a login can refuse requests if it is empty, for example to stop an application." />
    <HttpAccessFields form={props.form} />
    <ExtendedSection form={props.form}>
      <StandbyField form={props.form} server="ResourceManager" example="resourcemanager2:8088" />
      <TextField form={props.form} name="jobHistoryUrl" label="JobHistory URL" placeholder="localhost:19888" wrap
        hint="YARN can move the logs of a finished application to the JobHistory server." />
    </ExtendedSection>
  </>
);

const HdfsFields = (props: FieldsProps) => (
  <>
    <TextField form={props.form} name="url" label="URL" placeholder="namenode:9870" wrap
      hint="The default is http. For https, start the address with https://. Port 9871 uses https without it." />
    <TextField form={props.form} name="hdfsUser" label="HDFS user (optional)"
      hint="The user name for file permissions. Empty uses the default web user." />
    <HttpAccessFields form={props.form} />
    <ExtendedSection form={props.form}>
      <StandbyField form={props.form} server="NameNode" example="namenode2:9870" />
      <TextField form={props.form} name="dataNodeUrl" label="DataNode URL" placeholder="datanode:9864" wrap
        hint="File content comes from a DataNode. Set this URL when the DataNode address of the cluster is not reachable from this Mac, for example with an SSH tunnel or a reverse proxy." />
    </ExtendedSection>
  </>
);

const SftpFields = (props: FieldsProps) => (
  <SshHostField form={props.form}
    hint="The app uses the SSH keys, the SSH agent and ~/.ssh/config of this Mac. It cannot ask for a password." />
);

function LocalFields(props: FieldsProps) {
  async function choose() {
    try {
      const folder = await open({ directory: true });
      if (folder !== null) props.form.patch({ startFolder: folder });
    } catch (e) {
      reportError(e);
    }
  }
  return (
    <Field label="Start folder (optional)">
      <div class="cf-inline">
        <TextInput form={props.form} name="startFolder" placeholder="~" />
        <button type="button" onClick={() => void choose()}>Choose…</button>
      </div>
      <span class="cf-hint">Empty uses your home folder.</span>
    </Field>
  );
}

function ZeppelinFields(props: FieldsProps) {
  const values = () => props.form.values();
  return (
    <>
      <TextField form={props.form} name="url" label="URL" placeholder="localhost:8080" />
      <Field label="User name" error={props.form.errors().zeppelinUser}>
        <div class="cf-inline">
          <TextInput form={props.form} name="zeppelinUser" disabled={values().zeppelinAnonymous} />
          <CheckBox form={props.form} name="zeppelinAnonymous" label="Log in as anonymous" />
        </div>
      </Field>
      <Field label="Password">
        <PasswordField
          value={values().zeppelinPassword}
          onInput={(zeppelinPassword) => props.form.patch({ zeppelinPassword })}
          stored={props.form.storedPasswords().zeppelin && !values().zeppelinAnonymous}
          account={zeppelinAccount(props.form.conn.id)}
          owner={props.form.conn.name}
          disabled={values().zeppelinAnonymous}
        />
      </Field>
      <Section form={props.form} name="extended" title="Extended connection settings">
        <Field label="Zeppelin version">
          <input value={values().zeppelinVersion || "<Detect automatically>"} readOnly class="cf-readonly" />
        </Field>
        <LoginFields form={props.form} />
        <ProxyFields form={props.form} />
        <TunnelFields form={props.form} />
        <TextField form={props.form} name="timeoutSec" label="Operation timeout (s)" />
      </Section>
      <Section form={props.form} name="notifications" title="Notifications">
        <CheckField form={props.form} name="notifyExec" label="Enable paragraph execution notification" />
        <TextField form={props.form} name="notifySec" label="Notify if the execution time exceeds (s)" />
      </Section>
    </>
  );
}

const HiveFields = (props: FieldsProps) => (
  <TextField form={props.form} name="hiveUri" label="Metastore URI" placeholder="localhost:9083" />
);

function SchemaRegistryFields(props: FieldsProps) {
  const values = () => props.form.values();
  return (
    <>
      <TextField form={props.form} name="registryUrl" label="Schema registry URL (optional)" placeholder="localhost:8081"
        hint="Decodes Avro, Protobuf and JSON Schema messages." />
      <Show when={values().registryUrl.trim()}>
        <TextField form={props.form} name="registryUsername" label="Registry user (optional)" />
        <Show when={values().registryUsername.trim()}>
          <Field label="Registry password">
            <PasswordField
              value={values().registryPassword}
              onInput={(registryPassword) => props.form.patch({ registryPassword })}
              stored={props.form.storedPasswords().registry}
              account={registryAccount(props.form.conn.id)}
              owner={props.form.conn.name}
            />
          </Field>
        </Show>
      </Show>
    </>
  );
}

const KafkaFields = (props: FieldsProps) => (
  <>
    <TextField form={props.form} name="bootstrapServers" label="Bootstrap servers" placeholder="localhost:9092" />
    <CheckField form={props.form} name="kafkaTls" label="Use TLS" />
    <LoginFields form={props.form} />
    <Show when={props.form.values().basicAuth}>
      <Field label="SASL mechanism">
        <select value={props.form.values().saslMechanism}
          onChange={(e) => props.form.patch({ saslMechanism: e.currentTarget.value as SaslMechanism })}>
          <For each={SASL_MECHANISMS}>{(mechanism) => <option value={mechanism}>{mechanism}</option>}</For>
        </select>
      </Field>
    </Show>
    <SchemaRegistryFields form={props.form} />
  </>
);

const RegionField = (props: FieldsProps) =>
  <TextField form={props.form} name="region" label="Region" placeholder="us-east-1" />;

const ProfileField = (props: FieldsProps) => (
  <Show when={!props.form.values().basicAuth}>
    <TextField form={props.form} name="awsProfile" label="AWS profile (optional)" placeholder="default" wrap
      hint="A profile of ~/.aws/config or ~/.aws/credentials, SSO profiles included. Without a name, the app uses the default AWS login of this Mac." />
  </Show>
);

const S3_ENDPOINT = { example: "http://localhost:9000", hint: "The address of an S3-compatible server, for example Ceph." };

function S3Fields(props: FieldsProps) {
  const provider = () => s3Provider(props.form.conn.s3?.provider);
  const endpoint = () => {
    const { endpointExample: example, hint } = provider() ?? {};
    return hint ? { example, hint } : S3_ENDPOINT;
  };
  return (
    <>
      <RegionField form={props.form} />
      <TextField form={props.form} name="bucket" label="Bucket" />
      <TextField form={props.form} name="endpoint" label={provider() ? "Endpoint" : "Endpoint (optional)"}
        placeholder={endpoint().example} hint={endpoint().hint} />
      <TunnelFields form={props.form} />
      <LoginFields form={props.form} />
      <Show when={!provider()}><ProfileField form={props.form} /></Show>
      <ProxyFields form={props.form} />
    </>
  );
}

/** The fields of an AWS service that has one address for each region. */
const awsServiceFields = (service: string, example: string): Component<FieldsProps> => (props) => (
  <>
    <RegionField form={props.form} />
    <TextField form={props.form} name="endpoint" label="Endpoint (optional)" placeholder={example}
      hint={`Only for a private address of ${service}.`} />
    <LoginFields form={props.form} />
    <ProfileField form={props.form} />
    <ProxyFields form={props.form} />
  </>
);

const AzureFields = (props: FieldsProps) => (
  <>
    <UserField form={props.form} />
    <TextField form={props.form} name="container" label="Container" />
    <LoginPasswordField form={props.form} />
    <TextField form={props.form} name="endpoint" label="Endpoint (optional)" placeholder="https://account.blob.core.windows.net" wrap
      hint="Only for a national cloud or for Azurite, for example http://127.0.0.1:10000/devstoreaccount1." />
    <ProxyFields form={props.form} />
  </>
);

/** The fields below the name in the dialog of a connection. */
export const TYPE_FIELDS: Record<ConnectionType, Component<FieldsProps>> = {
  "spark-history": SparkHistoryFields,
  "spark-master": SparkMasterFields,
  yarn: YarnFields,
  flink: FlinkFields,
  hdfs: HdfsFields,
  sftp: SftpFields,
  local: LocalFields,
  hive: HiveFields,
  glue: awsServiceFields("Glue", "https://glue.us-east-1.amazonaws.com"),
  emr: awsServiceFields("EMR", "https://elasticmapreduce.us-east-1.amazonaws.com"),
  kafka: KafkaFields,
  s3: S3Fields,
  azure: AzureFields,
  zeppelin: ZeppelinFields,
};
