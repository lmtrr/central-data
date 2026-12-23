import { Dynamic } from "solid-js/web";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleX from "lucide-solid/icons/circle-x";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import Clock from "lucide-solid/icons/clock";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import { statusLabel, statusTone, type StatusTone } from "../format";

const ICONS: Record<StatusTone, typeof CircleCheck> = {
  success: CircleCheck,
  error: CircleX,
  running: LoaderCircle,
  pending: Clock,
  neutral: CircleDashed,
};

const DEFAULT_SIZE = 14;

export default function StatusIcon(props: { status: string | null | undefined; tone?: StatusTone; size?: number }) {
  const tone = () => props.tone ?? statusTone(props.status);
  return (
    <span class={`status-icon ${tone()}`}>
      <Dynamic component={ICONS[tone()]} size={props.size ?? DEFAULT_SIZE} />
    </span>
  );
}

/** The icon of a status and its text. */
export function StatusLabel(props: { status: string; tone?: StatusTone }) {
  return (
    <span class="status-cell">
      <StatusIcon status={props.status} tone={props.tone} />
      {statusLabel(props.status)}
    </span>
  );
}
