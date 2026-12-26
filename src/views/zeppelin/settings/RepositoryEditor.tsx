import { createSignal, Show } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import type { ZeppelinRepository } from "../../../zeppelin/types";
import { MAX_PORT, MIN_PORT } from "./faults";

interface Props {
  repository: ZeppelinRepository;
  onPatch: (patch: Partial<ZeppelinRepository>) => void;
}

export default function RepositoryEditor(props: Props) {
  const [proxyOpen, setProxyOpen] = createSignal(false);
  const r = () => props.repository;
  const patchProxy = (patch: ZeppelinRepository["proxy"]) => props.onPatch({ proxy: { ...r().proxy, ...patch } });
  return (
    <>
      <label class="zs-row zs-field"><span>ID</span><input value={r().id} disabled /></label>
      <label class="zs-row zs-field"><span>URL</span>
        <input value={r().url ?? ""} onInput={(e) => props.onPatch({ url: e.currentTarget.value })} /></label>
      <label class="zs-row zs-field"><span>User name</span>
        <input value={r().username ?? ""} onInput={(e) => props.onPatch({ username: e.currentTarget.value })} /></label>
      <label class="zs-row zs-field"><span>Password</span>
        <input type="password" value={r().password ?? ""} onInput={(e) => props.onPatch({ password: e.currentTarget.value })} /></label>
      <button class={`zs-collapser ${proxyOpen() ? "open" : ""}`} onClick={() => setProxyOpen(!proxyOpen())}>
        <ChevronRight size={13} class="disclosure" /> Proxy settings (optional)
      </button>
      <Show when={proxyOpen()}>
        <label class="zs-row zs-field"><span>Protocol</span>
          <input value={r().proxy?.protocol ?? ""} onInput={(e) => patchProxy({ protocol: e.currentTarget.value })} /></label>
        <label class="zs-row zs-field"><span>Host</span>
          <input value={r().proxy?.host ?? ""} onInput={(e) => patchProxy({ host: e.currentTarget.value })} /></label>
        <label class="zs-row zs-field"><span>Port</span>
          <input type="number" min={MIN_PORT} max={MAX_PORT} value={r().proxy?.port ? String(r().proxy!.port) : ""}
            onInput={(e) => patchProxy({ port: Number(e.currentTarget.value) || undefined })} /></label>
        <label class="zs-row zs-field"><span>User name</span>
          <input value={r().proxy?.login ?? ""} onInput={(e) => patchProxy({ login: e.currentTarget.value })} /></label>
        <label class="zs-row zs-field"><span>Password</span>
          <input type="password" value={r().proxy?.password ?? ""} onInput={(e) => patchProxy({ password: e.currentTarget.value })} /></label>
      </Show>
    </>
  );
}
