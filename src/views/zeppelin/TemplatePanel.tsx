import { createSignal, For, Show } from "solid-js";
import { keepKeys } from "../../keys";
import PanelHeader from "../../components/PanelHeader";
import { customTemplates, reserved, saveTemplates, type CustomTemplate } from "../../editor/templates";

const empty = { language: "spark.sql", label: "", code: "" };

export default function TemplatePanel(props: { close: () => void }) {
  const [current, setCurrent] = createSignal<CustomTemplate>();
  const [draft, setDraft] = createSignal(empty);
  const select = (item?: CustomTemplate) => {
    setCurrent(item);
    setDraft(item ?? empty);
  };
  const duplicate = () => reserved(draft().language, draft().label) || customTemplates().some(t =>
    t !== current() && t.label === draft().label && t.language === draft().language);
  function save(remove = false) {
    const items = customTemplates().filter(t => t !== current());
    if (!remove) items.push(draft());
    saveTemplates(items);
    select();
  }
  return <section class="note-nav template-panel" aria-label="Cell templates" onKeyDown={keepKeys}>
    <PanelHeader title="Cell templates" close={props.close} />
    <div class="note-nav-controls">
      <select aria-label="Saved templates" value={current() ? customTemplates().indexOf(current()!) : -1}
        onChange={e => select(customTemplates()[Number(e.currentTarget.value)])}>
        <option value="-1">New template</option>
        <For each={customTemplates()}>{(t, index) => <option value={index()}>{t.language}: {t.label}</option>}</For>
      </select>
      <select aria-label="Template language" value={draft().language} onChange={e => setDraft({ ...draft(), language: e.currentTarget.value })}>
        <option value="spark.sql">SQL</option><option value="pyspark">PySpark</option><option value="spark">Scala</option>
      </select>
      <input aria-label="Shortcut" placeholder="zexample" value={draft().label} onInput={e => setDraft({ ...draft(), label: e.currentTarget.value })} />
      <button disabled={!/^z[a-z]+$/.test(draft().label) || !draft().code.trim() || duplicate()} onClick={() => save()}>Save template</button>
      <Show when={current()}><button onClick={() => save(true)}>Delete template</button></Show>
    </div>
    <textarea aria-label="Template code" rows={4} spellcheck={false} value={draft().code}
      onInput={e => setDraft({ ...draft(), code: e.currentTarget.value })} />
    <small>{duplicate() ? "Shortcut already in use. " : ""}Start with z and use lowercase letters.
      {" Use ${1:name} for a field and ${0} for the final cursor. Templates are saved locally for all notebooks."}</small>
  </section>;
}
