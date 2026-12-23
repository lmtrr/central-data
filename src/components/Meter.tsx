const WARNING_SHARE = 0.8;
const ERROR_SHARE = 0.95;

function meterLevel(share: number): string {
  if (share >= ERROR_SHARE) return "error";
  return share >= WARNING_SHARE ? "warning" : "";
}

/** The used part of a total above zero. More than the total shows as a full bar. */
export default function Meter(props: { label: string; text: string; used: number; total: number; neutral?: boolean }) {
  const used = () => Math.min(Math.max(props.used, 0), props.total);
  const share = () => used() / props.total;
  const level = () => (props.neutral ? "" : meterLevel(share()));
  return (
    <div class="meter" role="meter" aria-label={props.label} aria-valuetext={props.text}
      aria-valuenow={used()} aria-valuemin={0} aria-valuemax={props.total}>
      <div class={`fill ${level()}`} style={{ width: `${share() * 100}%` }} />
    </div>
  );
}
