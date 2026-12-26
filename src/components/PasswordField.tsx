import { createMemo, createSignal, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import { reportError } from "../status";

// The length of the mask says nothing about the length of the password.
const MASK = "••••••••";
const ICON_SIZE = 14;

interface Props {
  // The text that the user typed. An empty text keeps the stored password.
  value: string;
  onInput: (value: string) => void;
  // A password for this account is in the keychain.
  stored: boolean;
  account: string;
  // The name of the connection, for the prompt of the device.
  owner: string;
  disabled?: boolean;
}

export default function PasswordField(props: Props) {
  const [visible, setVisible] = createSignal(false);
  const [focused, setFocused] = createSignal(false);
  // The password that came from the keychain. It leaves the form when the user hides it.
  const [revealed, setRevealed] = createSignal<string | null>(null);

  // A read of the props in a click handler can make a memo that is never disposed.
  const keepsStored = createMemo(() => props.stored && props.value === "");
  const shownText = () => (keepsStored() && !focused() ? MASK : props.value);

  // The native side asks for Touch ID or the login password. The result is null when the user closes that prompt.
  async function storedPassword(): Promise<string | null> {
    try {
      return await invoke<string | null>("secret_reveal", {
        connectionId: props.account,
        reason: `show the password of "${props.owner}"`,
      });
    } catch (e) {
      reportError(e);
      return null;
    }
  }

  async function show() {
    if (!keepsStored()) { setVisible(true); return; }
    const password = await storedPassword();
    // The user can type a new password before the answer arrives.
    if (password === null || !keepsStored()) return;
    setRevealed(password);
    props.onInput(password);
    setVisible(true);
  }

  function hide() {
    if (props.value === revealed()) props.onInput("");
    setRevealed(null);
    setVisible(false);
  }

  return (
    <div class="pw-field">
      <input
        type={visible() ? "text" : "password"}
        autocomplete="off"
        disabled={props.disabled}
        value={shownText()}
        placeholder={props.stored ? "Leave empty to keep the password" : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onInput={(e) => props.onInput(e.currentTarget.value)}
      />
      <Show when={props.stored || props.value !== ""}>
        <button
          type="button"
          class="icon-btn pw-toggle"
          disabled={props.disabled}
          title={visible() ? "Hide password" : "Show password"}
          onClick={() => (visible() ? hide() : void show())}
        >
          {visible() ? <EyeOff size={ICON_SIZE} /> : <Eye size={ICON_SIZE} />}
        </button>
      </Show>
    </div>
  );
}
