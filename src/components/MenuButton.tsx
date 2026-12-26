import { createSignal, Show, type JSX } from "solid-js";
import PopupMenu, { type MenuItem } from "./PopupMenu";
import { placeBelow, type MenuPlace } from "./menuPlace";

interface Props {
  items: MenuItem[];
  children: JSX.Element;
  class?: string;
  title?: string;
  disabled?: boolean;
  /** Runs an item that is the only one, without a menu. */
  direct?: boolean;
}

/** A button that opens a menu below itself. */
export default function MenuButton(props: Props) {
  const [place, setPlace] = createSignal<MenuPlace | null>(null);
  const onlyItem = () => (props.direct && props.items.length === 1 ? props.items[0] : undefined);

  function open(button: HTMLElement) {
    const item = onlyItem();
    if (item) item.onClick?.();
    else setPlace(placeBelow(button));
  }

  return (
    <>
      <button
        class={props.class}
        title={props.title}
        disabled={props.disabled}
        aria-haspopup={onlyItem() ? undefined : "menu"}
        aria-expanded={onlyItem() ? undefined : !!place()}
        onClick={(e) => open(e.currentTarget)}
      >
        {props.children}
      </button>
      <Show when={place()}>
        {(at) => <PopupMenu {...at()} items={props.items} onClose={() => setPlace(null)} />}
      </Show>
    </>
  );
}
