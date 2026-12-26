import { createComputed, createMemo, createSignal, on, Show } from "solid-js";
import { AnsiUp } from "ansi_up";
import { themeName, type ThemeName } from "../../../appearance";
import { lastState } from "../../../colorCodes";

const ANSI_NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
// The terminal colors of a result: the normal row and the bright row, for each theme.
const ANSI_THEMES: Record<ThemeName, string[][]> = {
  dark: [
    ["#6B6B72", "#F85149", "#3FB950", "#D29922", "#6CA0FF", "#D2A8FF", "#56D4DD", "#E8E8EA"],
    ["#9A9AA0", "#FFA198", "#7EE787", "#F2CC60", "#79C0FF", "#E6A5FF", "#76E3EA", "#FFFFFF"],
  ],
  light: [
    ["#6E7781", "#CF222E", "#1A7F37", "#9A6700", "#0969DA", "#8250DF", "#1B7C83", "#24292F"],
    ["#57606A", "#A40E26", "#116329", "#7D4E00", "#218BFF", "#A475F9", "#3192AA", "#1D1D1F"],
  ],
};

function hexToRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

type AnsiColor = { rgb: [number, number, number]; class_name: string };

// A converter keeps an open color and a partial escape, so each conversion needs its own.
function ansiFor(theme: ThemeName): AnsiUp {
  const converter = new AnsiUp();
  const themed = converter as unknown as {
    ansi_colors: AnsiColor[][];
    palette_256: AnsiColor[];
  };
  themed.ansi_colors = ANSI_THEMES[theme].map((row, i) =>
    row.map((hex, j) => ({
      rgb: hexToRgb(hex),
      class_name: `ansi-${i === 0 ? ANSI_NAMES[j] : `bright-${ANSI_NAMES[j]}`}`,
    })),
  );
  const named = themed.ansi_colors.flat();
  themed.palette_256.splice(0, named.length, ...named);
  return converter;
}

const TEXT_STEP = 64 * 1024;

/** Stops after the line that passes the limit, because a live log can be long and changes many times each second. */
function terminalText(data: string, limit: number): string {
  let text = "";
  let start = 0;
  while (start < data.length && text.length <= limit) {
    const newline = data.indexOf("\n", start);
    const end = newline < 0 ? data.length : newline;
    text += lastState(data.slice(start, end)) + (newline < 0 ? "" : "\n");
    start = end + 1;
  }
  return text;
}

/** The start of the line at this position, or of the last line when the text has no later line. */
function lineStart(data: string, position: number): number {
  const next = data.indexOf("\n", position) + 1;
  if (next > 0 && next < data.length) return next;
  return data.lastIndexOf("\n", data.length - 2) + 1;
}

/**
 * The text of a cell with its terminal colors. A long text shows its first part. A text that grows while the user looks
 * at its end shows its last part.
 */
export default function TextOutput(props: { data: string; isAtEnd: () => boolean }) {
  const [limit, setLimit] = createSignal(TEXT_STEP);
  const [start, setStart] = createSignal(0);
  createComputed(on(() => props.data, (data, before) => {
    if (before === undefined) return;
    if (data.length < before.length) return setStart(0);
    if (!props.isAtEnd() || terminalText(data.slice(start()), limit()).length <= limit()) return;
    // Half of the limit stays, so the start does not move with each new line.
    setStart(Math.max(start(), lineStart(data, data.length - limit() / 2)));
  }));
  const text = createMemo(() => terminalText(props.data.slice(start()), limit()));
  const visible = createMemo(() => {
    if (text().length <= limit()) return text();
    const end = /[\uD800-\uDBFF]/.test(text()[limit() - 1]) ? limit() - 1 : limit();
    return text().slice(0, end);
  });
  function showAll() {
    setLimit(Infinity);
    setStart(0);
  }
  const ShowAll = () => <button onClick={showAll}>Show all output</button>;
  return <>
    <Show when={start() > 0}><div class="result-more"><ShowAll /></div></Show>
    {/* eslint-disable-next-line solid/no-innerhtml -- ansi_up escapes the HTML of the text */}
    <pre class="result-text" innerHTML={ansiFor(themeName()).ansi_to_html(visible())} />
    <Show when={text().length > limit()}>
      <div class="result-more">
        <button onClick={() => setLimit(n => n + TEXT_STEP)}>Show more output</button>
        <Show when={start() === 0}><ShowAll /></Show>
      </div>
    </Show>
  </>;
}
