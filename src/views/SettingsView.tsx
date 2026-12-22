import { createMemo, createSignal, For, onMount, type JSX } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { setSetting, setting, state } from "../store";
import { exportConnections, importConnections } from "../connections/transfer";
import { reportError, reportInfo, reportSuccess } from "../status";
import {
  appearance, CODE_FONT_SIZES, CODE_FONTS, isFontInstalled, resetAppearance, THEME_CHOICES, UI_FONTS, UI_SCALES,
} from "../appearance";
import { SORT_MODES, type SortMode } from "../connections/groups";
import { AUTO_REFRESH_CHOICES } from "./spark/query";

const TIME_MODES = [
  { value: "local", label: "Local" },
  { value: "utc", label: "UTC" },
];
const SYSTEM_FONT = "";
const CODE_SAMPLE = `SELECT bucket, count(*) AS n
FROM nums WHERE id % 7 = 0  -- sample`;

const counted = (n: number) => `${n} connection${n === 1 ? "" : "s"}`;

async function runExport() {
  try {
    if (await exportConnections()) reportSuccess(`Exported ${counted(state.connections.length)}`);
  } catch (e) {
    reportError(e);
  }
}

async function runImport() {
  try {
    const added = await importConnections();
    if (added === null) return;
    if (added === 0) reportInfo("The file has no new connections.");
    else reportSuccess(`Imported ${counted(added)}. Enter the passwords in the connection settings.`);
  } catch (e) {
    reportError(e);
  }
}

interface Choice { value: string; label: string }

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section class="settings-section">
      <h3>{props.title}</h3>
      {props.children}
    </section>
  );
}

function Row(props: { label: string; hint?: string; children: JSX.Element }) {
  return (
    <div class="setting-row">
      <div>
        <div class="setting-label">{props.label}</div>
        {props.hint && <div class="setting-hint">{props.hint}</div>}
      </div>
      {props.children}
    </div>
  );
}

function Segmented(props: { choices: Choice[]; value: string; onPick: (value: string) => void }) {
  return (
    <div class="segmented">
      <For each={props.choices}>
        {(c) => <button class={props.value === c.value ? "active" : ""} onClick={() => props.onPick(c.value)}>{c.label}</button>}
      </For>
    </div>
  );
}

function Select(props: { choices: Choice[]; value: string; onPick: (value: string) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onPick(e.currentTarget.value)}>
      <For each={props.choices}>{(c) => <option value={c.value}>{c.label}</option>}</For>
    </select>
  );
}

export default function SettingsView() {
  const [installed, setInstalled] = createSignal<string[]>([]);
  onMount(() => setInstalled([...UI_FONTS, ...CODE_FONTS].filter(isFontInstalled)));

  // The fonts on this Mac, and the saved font also when it is not found.
  const fontChoices = (fonts: string[], saved: string, systemLabel: string) => createMemo<Choice[]>(() => {
    const names = fonts.filter((f) => installed().includes(f));
    const current = saved && !names.includes(saved) ? [saved] : [];
    return [{ value: SYSTEM_FONT, label: systemLabel }, ...[...current, ...names].map((f) => ({ value: f, label: f }))];
  });
  const uiFonts = () => fontChoices(UI_FONTS, appearance().uiFont, "System font")();
  const codeFonts = () => fontChoices(CODE_FONTS, appearance().codeFont, "System monospace")();

  return (
    <div class="settings-view">
      <h2>Settings</h2>

      <Section title="Appearance">
        <Row label="Theme" hint="System follows the appearance of macOS">
          <Segmented choices={THEME_CHOICES} value={appearance().theme} onPick={(v) => setSetting("theme", v)} />
        </Row>
        <Row label="Interface font" hint="The font of menus, tables and labels">
          <Select choices={uiFonts()} value={appearance().uiFont} onPick={(v) => setSetting("uiFont", v)} />
        </Row>
        <Row label="Interface size" hint="Scales all text and controls. Shortcuts: ⌘+, ⌘− and ⌘0">
          <Select
            choices={UI_SCALES.map((s) => ({ value: String(s), label: `${s} %` }))}
            value={String(appearance().uiScale)}
            onPick={(v) => setSetting("uiScale", Number(v))}
          />
        </Row>
      </Section>

      <Section title="Code">
        <Row label="Code font" hint="The font of editors, logs and text results">
          <Select choices={codeFonts()} value={appearance().codeFont} onPick={(v) => setSetting("codeFont", v)} />
        </Row>
        <Row label="Code font size">
          <Select
            choices={CODE_FONT_SIZES.map((s) => ({ value: String(s), label: `${s} px` }))}
            value={String(appearance().codeFontSize)}
            onPick={(v) => setSetting("codeFontSize", Number(v))}
          />
        </Row>
        <pre class="settings-sample">{CODE_SAMPLE}</pre>
      </Section>

      <Section title="Data">
        <Row label="Time display" hint="Time zone used for all dates and times">
          <Segmented choices={TIME_MODES} value={setting("timeZone", "local")} onPick={(v) => setSetting("timeZone", v)} />
        </Row>
        <Row label="Default auto-refresh" hint="Used when a connection has no saved choice">
          <Select
            choices={AUTO_REFRESH_CHOICES.map((c) => ({ value: String(c.seconds), label: c.label === "Off" ? "Off" : `Every ${c.seconds} s` }))}
            value={String(setting("defaultAutoRefresh", 0))}
            onPick={(v) => setSetting("defaultAutoRefresh", Number(v))}
          />
        </Row>
        <Row label="Sort connections by" hint="Groups always come before connections">
          <Select
            choices={SORT_MODES}
            value={setting<SortMode>("connectionSort", "added")}
            onPick={(v) => setSetting("connectionSort", v)}
          />
        </Row>
      </Section>

      <Section title="Connections">
        <Row label="Export connections" hint="Writes a JSON file without passwords and secret keys">
          <button disabled={state.connections.length === 0} onClick={() => void runExport()}>Export…</button>
        </Row>
        <Row label="Import connections" hint="Adds the connections of a file. It does not change the connections that you have">
          <button onClick={() => void runImport()}>Import…</button>
        </Row>
      </Section>

      <Section title="Diagnostics">
        <Row label="Log files" hint="Errors of the app and its services. Add them to a problem report">
          <button onClick={() => void invoke("reveal_logs").catch(reportError)}>Show in Finder</button>
        </Row>
      </Section>

      <div class="settings-footer">
        <button onClick={resetAppearance}>Reset appearance</button>
      </div>
    </div>
  );
}
