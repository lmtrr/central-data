import { onCleanup, Show } from "solid-js";
import { themeName } from "../../../appearance";
import { cssToken } from "./cssToken";
import { sendEventsToApp } from "./frameEvents";

/** The server puts this message after an output that it cut. Its close button needs a script of the server page. */
const CUT_OUTPUT = /^\s*<div class="result-alert[^>]*>.*Output is truncated<\/strong> to (\d+) (bytes|rows)\. Learn more about <strong>([^<]+)<\/strong>.*<\/div>\s*$/s;

interface CutLimit { count: number; unit: string; setting: string }

function cutLimit(html: string): CutLimit | undefined {
  const match = CUT_OUTPUT.exec(html);
  if (!match) return undefined;
  const [, count, unit, setting] = match;
  return { count: Number(count), unit, setting };
}

// The policy comes before the output, so the output cannot change it.
const NO_SCRIPTS = `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; frame-src 'none'">`;

// The frame is a separate document, so it gets the colors and the fonts of the theme as plain values.
function htmlDoc(data: string): string {
  const scheme = themeName();
  return `<!doctype html><html><head>${NO_SCRIPTS}<style>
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
    // The links property of a document does not have the links of an SVG image.
    for (const link of frame.contentDocument?.querySelectorAll("a, area") ?? []) link.setAttribute("target", "_blank");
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

  // WebKit calls no listener in a frame that does not allow scripts. The policy in the document blocks the scripts.
  return <iframe class="result-html" title="HTML result" sandbox="allow-same-origin allow-popups allow-scripts" srcdoc={props.doc}
    onLoad={(e) => { sendLinksToBrowser(e.currentTarget); sendEventsToApp(e.currentTarget); fitFrame(e.currentTarget); }} />;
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
