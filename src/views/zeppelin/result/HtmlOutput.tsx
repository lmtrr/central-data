import { onCleanup, Show } from "solid-js";
import { themeName } from "../../../appearance";
import { cssToken } from "./cssToken";

/** The server puts this message after an output that it cut. Its close button needs a script of the server page. */
const CUT_OUTPUT = /^\s*<div class="result-alert[^>]*>.*Output is truncated<\/strong> to (\d+) (bytes|rows)\. Learn more about <strong>([^<]+)<\/strong>.*<\/div>\s*$/s;

interface CutLimit { count: number; unit: string; setting: string }

function cutLimit(html: string): CutLimit | undefined {
  const match = CUT_OUTPUT.exec(html);
  if (!match) return undefined;
  const [, count, unit, setting] = match;
  return { count: Number(count), unit, setting };
}

// The frame is a separate document, so it gets the colors and the fonts of the theme as plain values.
function htmlDoc(data: string): string {
  const scheme = themeName();
  return `<!doctype html><html><head><style>
    :root{color-scheme:${scheme}}
    body{margin:0;padding:0;background:${cssToken("--content")};color:${cssToken("--text")};font:13px ${cssToken("--ui-font")};-webkit-font-smoothing:antialiased}
    body>:first-child,body>:first-child>:first-child{margin-top:0}
    body>:last-child,body>:last-child>:last-child{margin-bottom:0}
    a{color:${cssToken("--accent")}}
    ::selection{background:color-mix(in srgb,${cssToken("--accent")} 35%,transparent)}
    img[src^="data:image/png"]{background:#fff}
    code,pre{font:${cssToken("--code-size")} ${cssToken("--mono")};color:${cssToken("--text")}}
    </style></head><body>${data}</body></html>`;
}

function HtmlFrame(props: { doc: string }) {
  let observer: ResizeObserver | undefined;
  onCleanup(() => observer?.disconnect());

  // The security policy blocks a link that opens in the frame, and then the output is gone.
  // A link that asks for a new window goes to the Rust side, which opens the browser.
  function sendLinksToBrowser(frame: HTMLIFrameElement) {
    for (const link of frame.contentDocument?.links ?? []) link.target = "_blank";
  }

  function fitFrame(frame: HTMLIFrameElement) {
    observer?.disconnect();
    const body = frame.contentDocument?.body;
    if (!body) return;
    const fit = () => {
      const height = body.scrollHeight;
      frame.style.height = `${height}px`;
      // Content with viewport units grows with the frame, so a fit never ends. Let the frame scroll instead.
      return body.scrollHeight <= height;
    };
    if (!fit() || typeof ResizeObserver === "undefined") return;
    // The body has no width while its tab is hidden. Keep the last height then.
    observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width && !fit()) observer?.disconnect();
    });
    observer.observe(body);
  }

  /** The frame is a separate document, so its clicks do not reach the cell. */
  function sendClicksToCell(frame: HTMLIFrameElement) {
    for (const type of ["click", "dblclick"]) {
      frame.contentDocument?.addEventListener(type, () => frame.dispatchEvent(new MouseEvent(type, { bubbles: true })));
    }
  }

  return <iframe class="result-html" sandbox="allow-same-origin allow-popups" srcdoc={props.doc}
    onLoad={(e) => { sendLinksToBrowser(e.currentTarget); sendClicksToCell(e.currentTarget); fitFrame(e.currentTarget); }} />;
}

export default function HtmlOutput(props: { data: string }) {
  return (
    <Show when={cutLimit(props.data)} fallback={<HtmlFrame doc={htmlDoc(props.data)} />}>
      {(limit) => (
        <p class="result-cut">
          Zeppelin cut the output at {limit().count.toLocaleString()} {limit().unit}.
          To see more, increase <code>{limit().setting}</code> on the server.
        </p>
      )}
    </Show>
  );
}
