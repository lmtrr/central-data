import { createSignal, onMount } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { connectionFrom, formErrors, formFrom, type ConnectionForm, type FormErrors } from "../../connections/form";
import { registryAccount, secretAccounts, zeppelinAccount } from "../../connections/secrets";
import type { Connection } from "../../connections/types";

export type FormState = ReturnType<typeof createFormState>;
export type SectionName = "extended" | "notifications";

const EXTENDED_FIELDS: (keyof ConnectionForm)[] =
  ["timeoutSec", "masterUrl", "nodeManagerUrl", "jobHistoryUrl", "dataNodeUrl", "standbyUrl"];
const ZEPPELIN_EXTENDED_FIELDS: (keyof ConnectionForm)[] = ["username", "sshHost", "proxyHost", "proxyPort"];

function sectionsWithErrors(conn: Connection, errors: FormErrors): SectionName[] {
  const extended = conn.type === "zeppelin" ? [...EXTENDED_FIELDS, ...ZEPPELIN_EXTENDED_FIELDS] : EXTENDED_FIELDS;
  return [
    ...(extended.some((field) => errors[field]) ? ["extended" as const] : []),
    ...(errors.notifySec ? ["notifications" as const] : []),
  ];
}

const isStored = (account: string) => invoke<boolean>("secret_exists", { connectionId: account }).catch(() => false);

/** The typed values of the dialog, their errors and its open sections. */
export function createFormState(conn: Connection, isNew: boolean, onChange: () => void) {
  const saved = formFrom(conn);
  const [values, setValues] = createSignal(saved);
  const [errors, setErrors] = createSignal<FormErrors>({});
  const [openSections, setOpenSections] = createSignal<ReadonlySet<SectionName>>(new Set());
  const [storedPasswords, setStoredPasswords] = createSignal({ http: false, zeppelin: false, registry: false });
  // A test fills in the version. That is not a change of the user.
  const typed = () => JSON.stringify({ ...values(), zeppelinVersion: "" });
  const typedAtStart = typed();

  onMount(async () => {
    if (isNew) return;
    const { id } = conn;
    const accounts = secretAccounts(conn);
    const [http, zeppelin, registry] = await Promise.all([id, zeppelinAccount(id), registryAccount(id)]
      .map(async (account) => accounts.includes(account) && isStored(account)));
    setStoredPasswords({ http, zeppelin, registry });
  });

  function patch(changes: Partial<ConnectionForm>) {
    setValues((all) => ({ ...all, ...changes }));
    onChange();
  }

  function toggleSection(name: SectionName) {
    setOpenSections((open) => {
      const next = new Set(open);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  }

  /** The result is false when a field has an error. */
  function validate(): boolean {
    const found = formErrors(conn, values());
    // A collapsed section hides its error, and then Save seems to do nothing.
    setOpenSections((open) => new Set([...open, ...sectionsWithErrors(conn, found)]));
    setErrors(found);
    return Object.keys(found).length === 0;
  }

  return {
    conn, isNew, values, errors, storedPasswords, patch, toggleSection, validate,
    isOpen: (name: SectionName) => openSections().has(name),
    hasChanges: () => typed() !== typedAtStart,
    connection: () => connectionFrom(conn, values(), saved),
  };
}
