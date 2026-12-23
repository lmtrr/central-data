import { Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import Cloud from "lucide-solid/icons/cloud";
import FileIcon from "lucide-solid/icons/file";
import FolderLock from "lucide-solid/icons/folder-lock";
import House from "lucide-solid/icons/house";
import type { ConnectionType } from "../connections/types";
import BrandIcon, { hasBrand } from "./BrandIcon";

const TYPE_ICONS: Partial<Record<ConnectionType, typeof FileIcon>> = { sftp: FolderLock, local: House, azure: Cloud };

export default function TypeIcon(props: { type?: ConnectionType }) {
  return (
    <Show
      when={props.type && hasBrand(props.type) && props.type}
      fallback={<Dynamic component={(props.type && TYPE_ICONS[props.type]) ?? FileIcon} size={14} />}
    >
      {(type) => <BrandIcon type={type()} />}
    </Show>
  );
}
