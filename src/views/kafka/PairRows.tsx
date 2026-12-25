import { Index } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";

export interface KafkaPair { key: string; value: string }

interface Props {
  label: string;
  /** The name of one row, for example "Header". */
  item: string;
  keyLabel: string;
  keyPlaceholder: string;
  pairs: KafkaPair[];
  onChange: (pairs: KafkaPair[]) => void;
}

/** A row of a Kafka dialog with a list of names and values. */
export default function KafkaPairRows(props: Props) {
  const change = (index: number, part: Partial<KafkaPair>) =>
    props.onChange(props.pairs.map((pair, i) => (i === index ? { ...pair, ...part } : pair)));

  return (
    <div class="cf-row">
      <span class="cf-label">{props.label}</span>
      <div class="cf-field">
        <Index each={props.pairs}>
          {(pair, i) => (
            <div class="cf-inline">
              <input aria-label={props.keyLabel} placeholder={props.keyPlaceholder} value={pair().key}
                onInput={(e) => change(i, { key: e.currentTarget.value })} />
              <input aria-label={`${props.item} value`} placeholder="Value" value={pair().value}
                onInput={(e) => change(i, { value: e.currentTarget.value })} />
              <button class="icon-btn" title={`Remove ${props.item.toLowerCase()}`}
                onClick={() => props.onChange(props.pairs.filter((_, index) => index !== i))}><X /></button>
            </div>
          )}
        </Index>
        <div>
          <button onClick={() => props.onChange([...props.pairs, { key: "", value: "" }])}>
            <Plus size={13} /> Add {props.item.toLowerCase()}
          </button>
        </div>
      </div>
    </div>
  );
}
