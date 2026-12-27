import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { isComposingKey } from "../composition";
import { connectionMenu, flatMenu, type ConnectionMenuItem } from "../connections/menu";
import { iconColor } from "./BrandIcon";
import { returnFocusOnClose } from "./focus";
import { closeOnOutsideClick, type MenuPlace } from "./menuPlace";
import { pointerMoved } from "./pointer";
import { inWindow } from "./PopupMenu";
import { themeName } from "../appearance";
import Home from "lucide-solid/icons/house";
import Cloud from "lucide-solid/icons/cloud";
import FolderLock from "lucide-solid/icons/folder-lock";
import sparkSvg from "../assets/brands/apachespark.svg?raw";
import hadoopSvg from "../assets/brands/apachehadoop.svg?raw";
import hiveSvg from "../assets/brands/apachehive.svg?raw";
import kafkaSvg from "../assets/brands/apachekafka.svg?raw";
import s3Svg from "../assets/brands/s3.svg?raw";
import zeppelinPng from "../assets/brands/zeppelin.png";
import emrSvg from "../assets/brands/aws-emr.svg?raw";
import glueSvg from "../assets/brands/aws-glue.svg?raw";
import gcsSvg from "../assets/brands/googlecloudstorage.svg?raw";
import alibabaSvg from "../assets/brands/alibabacloud.svg?raw";
import cloudflareSvg from "../assets/brands/cloudflare.svg?raw";
import doSvg from "../assets/brands/digitalocean.svg?raw";
import akamaiSvg from "../assets/brands/akamai.svg?raw";
import minioSvg from "../assets/brands/minio.svg?raw";
import yandexSvg from "../assets/brands/yandexcloud.svg?raw";
import flinkSvg from "../assets/brands/apacheflink.svg?raw";

const SVG_ICONS: Record<string, { hex: string; svg: string }> = {
  "aws-emr": { hex: "#8C4FFF", svg: emrSvg },
  "aws-glue": { hex: "#8C4FFF", svg: glueSvg },
  apachespark: { hex: "#E25A1C", svg: sparkSvg },
  apachehadoop: { hex: "#66CCFF", svg: hadoopSvg },
  apachehive: { hex: "#FDEE21", svg: hiveSvg },
  apachekafka: { hex: "#231F20", svg: kafkaSvg },
  apacheflink: { hex: "#E6526F", svg: flinkSvg },
  alibabacloud: { hex: "#FF6A00", svg: alibabaSvg },
  cloudflare: { hex: "#F38020", svg: cloudflareSvg },
  digitalocean: { hex: "#0080FF", svg: doSvg },
  googlecloudstorage: { hex: "#AECBFA", svg: gcsSvg },
  akamai: { hex: "#0096A9", svg: akamaiSvg },
  minio: { hex: "#C72E49", svg: minioSvg },
  yandexcloud: { hex: "#5282FF", svg: yandexSvg },
  s3: { hex: "#7AA116", svg: s3Svg },
};

export function MenuIcon(props: { icon: string }) {
  const def = () => SVG_ICONS[props.icon];
  return (
    <Show when={def()} fallback={
      props.icon === "zeppelin" ? (
        <img class="menu-icon" src={zeppelinPng} alt="" />
      ) : props.icon === "home" ? (
        <span class="menu-icon lucide"><Home size={15} /></span>
      ) : props.icon === "sftp" ? (
        <span class="menu-icon lucide"><FolderLock size={15} /></span>
      ) : (
        <span class="menu-icon lucide"><Cloud size={15} /></span>
      )
    }>
      <span
        class="menu-icon brand-icon"
        aria-hidden="true"
        style={{ color: iconColor(def().hex, themeName()) }}
        // eslint-disable-next-line solid/no-innerhtml -- the app bundles the SVG
        innerHTML={def().svg}
      />
    </Show>
  );
}

const LIST_ID = "add-connection-services";
const optionId = (item: ConnectionMenuItem) => `${LIST_ID}-${item.id}`;

interface Props extends MenuPlace {
  /** Closes the menu and opens the form of the service. */
  onPick: (id: string) => void;
  onClose: () => void;
}

export default function AddConnectionMenu(props: Props) {
  const [filter, setFilter] = createSignal("");
  const [index, setIndex] = createSignal(0);
  const [position, setPosition] = createSignal({ x: props.x, y: props.y });
  let menu!: HTMLDivElement;
  let inputEl: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;

  returnFocusOnClose();

  const flat = createMemo(() => flatMenu(filter()));
  const active = (): ConnectionMenuItem | undefined => flat()[index()];

  function move(delta: 1 | -1) {
    if (flat().length === 0) return;
    setIndex((index() + delta + flat().length) % flat().length);
    list?.querySelector(".add-conn-item.active")?.scrollIntoView?.({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (isComposingKey(e)) return;
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); const it = active(); if (it) props.onPick(it.id); }
    else if (e.key === "Escape") props.onClose();
  }

  closeOnOutsideClick(".add-conn-menu", () => props.opener, () => props.onClose());
  onMount(() => {
    setPosition({
      x: inWindow(props.x, menu.offsetWidth, window.innerWidth),
      y: inWindow(props.y, menu.offsetHeight, window.innerHeight),
    });
    inputEl?.focus();
  });

  return (
    <div
      ref={menu}
      class="popup add-conn-menu"
      style={{ position: "fixed", left: `${position().x}px`, top: `${position().y}px` }}
      onKeyDown={onKeyDown}
    >
      <input
        ref={inputEl}
        class="add-conn-filter"
        placeholder="Search services"
        role="combobox"
        aria-label="Search services"
        aria-expanded={flat().length > 0}
        aria-controls={LIST_ID}
        aria-activedescendant={active() && optionId(active()!)}
        value={filter()}
        onInput={(e) => { setFilter(e.currentTarget.value); setIndex(0); }}
      />
      <div class="add-conn-list" ref={list} id={LIST_ID} role="listbox" aria-label="Services" hidden={flat().length === 0}>
        <For each={connectionMenu(filter())}>
          {(group) => (
            <div role="group" aria-label={group.title}>
              <div class="add-conn-group" aria-hidden="true">{group.title}</div>
              <For each={group.items}>
                {(it) => (
                  <div
                    id={optionId(it)}
                    role="option"
                    aria-selected={active() === it}
                    class={`add-conn-item ${active() === it ? "active" : ""}`}
                    title={it.label}
                    onMouseMove={(e) => { if (pointerMoved(e)) setIndex(flat().indexOf(it)); }}
                    onClick={() => props.onPick(it.id)}
                  >
                    <MenuIcon icon={it.icon} />
                    <span class="add-conn-label">{it.label}</span>
                  </div>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
      <div role="status">
        <Show when={flat().length === 0}><div class="add-conn-empty">No results</div></Show>
      </div>
    </div>
  );
}
