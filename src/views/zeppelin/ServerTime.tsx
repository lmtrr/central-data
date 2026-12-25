import { serverTime } from "../../zeppelin/serverClock";

export default function ServerTime(props: { class: string; server?: string; clock: number }) {
  const shown = () => serverTime(props.server, props.clock);
  return <span class={props.class} title={shown().hint}>{shown().text}</span>;
}
