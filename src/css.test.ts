import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const css = read("./styles.css").replace(/@import "(.*)";/g, (_all, path: string) => read(path));

function ruleBody(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = css.match(new RegExp(`${esc}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : "";
}

describe("tab pill close button", () => {
  it("is always laid out and hidden only by opacity/visibility", () => {
    const base = ruleBody(".pill-close");
    expect(base).not.toMatch(/display\s*:\s*none/);
    expect(base).toMatch(/display\s*:\s*inline-flex/);
    const hover = ruleBody(".tab-pill:hover .pill-close, .tab-pill.active .pill-close");
    expect(hover).not.toMatch(/display\s*:/);
    expect(hover).toMatch(/opacity|visibility/);
  });

  it("gives .pane-header a fixed height", () => {
    expect(ruleBody(".pane-header")).toMatch(/height\s*:\s*30px/);
  });
});

describe("tree and pill icons", () => {
  it("tree icons have a fixed size and never shrink in the flex row", () => {
    const body = ruleBody(".tree-icon");
    expect(body).toMatch(/flex\s*:\s*none|flex-shrink\s*:\s*0/);
    expect(body).toMatch(/width\s*:\s*16px/);
    expect(body).toMatch(/height\s*:\s*16px/);
    expect(ruleBody(".tree-item svg")).toMatch(/flex\s*:\s*none|flex-shrink\s*:\s*0/);
  });
});

describe("rail buttons", () => {
  it("are 18px icons in 36px hit targets that fill the width of the rail", () => {
    expect(ruleBody(".rail")).toMatch(/align-items\s*:\s*stretch/);
    expect(ruleBody(".rail-btn")).toMatch(/height\s*:\s*36px/);
    expect(css).toMatch(/\.rail-btn\s+svg\s*\{[^}]*width\s*:\s*18px[^}]*height\s*:\s*18px/);
  });
});

describe("zeppelin settings dialog layout", () => {
  it("dialog uses the bounded min() size", () => {
    const rule = css.match(/\.zep-settings\s*\{[^}]*\}/)![0];
    expect(rule).toContain("width: min(960px, 92vw)");
    expect(rule).toContain("height: min(680px, 88vh)");
  });

  it("the properties table is fixed-layout with set column widths", () => {
    expect(css).toMatch(/\.zs-table\s*\{[^}]*table-layout:\s*fixed/);
    expect(css).toMatch(/\.zs-props col\.c-name\s*\{[^}]*width:\s*28%/);
    expect(css).toMatch(/\.zs-props col\.c-value\s*\{[^}]*width:\s*34%/);
    expect(css).toMatch(/\.zs-props col\.c-type\s*\{[^}]*width:\s*90px/);
    expect(css).toMatch(/\.zs-table input[^{]*\{[^}]*width:\s*100%/);
    expect(css).toMatch(/\.zs-table td\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  it("properties and dependencies get their own scroll areas", () => {
    expect(css).toMatch(/\.zs-props-wrap\s*\{[^}]*overflow:\s*auto/);
    expect(css).toMatch(/\.zs-deps-wrap\s*\{[^}]*overflow:\s*auto/);
  });
});

describe("toolbar and gutter alignment", () => {
  it("button svgs never shrink and toolbar buttons use the size token", () => {
    expect(css).toMatch(/button\s*>\s*svg\s*{[^}]*flex:\s*none/);
    expect(css).toMatch(/\.icon-btn\s*{[^}]*width:\s*var\(--tb-btn\)/);
    expect(css).toMatch(/\.icon-btn\s*{[^}]*height:\s*var\(--tb-btn\)/);
  });

  it("note status is centered in the status bar and stays on one line", () => {
    expect(css).toMatch(/\.note-status\s*{[^}]*display:\s*inline-flex/);
    expect(css).toMatch(/\.note-status\s*{[^}]*align-items:\s*center/);
    expect(css).toMatch(/\.note-status\s*{[^}]*white-space:\s*nowrap/);
  });

  it("glyph and chevron share a centered line-1 row derived from editor metrics", () => {
    expect(css).toMatch(/\.pg-line1\s*{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.pg-line1\s*{[^}]*align-items:\s*center/);
    expect(css).toMatch(/\.pg-line1\s*{[^}]*height:\s*var\(--cm-line-h\)/);
    expect(css).toMatch(/\.pgutter\s*{[^}]*padding-top:\s*var\(--cm-pad-top\)/);
    expect(css).toMatch(/\.pg-glyph\s*{[^}]*display:\s*grid/);
    expect(css).toMatch(/\.pg-glyph\s*{[^}]*place-items:\s*center/);
    expect(css).toMatch(/\.pg-glyph\s*{[^}]*width:\s*20px/);
    expect(css).toMatch(/\.pg-chevron\s*{[^}]*width:\s*16px/);
    expect(css).toMatch(/\.pg-glyph\s*{[^}]*padding:\s*0/);
    expect(css).toMatch(/\.pg-chevron\s*{[^}]*padding:\s*0/);
  });

  it("the status text is separated from its link by a gap", () => {
    expect(css).toMatch(/\.note-status\s*{[^}]*gap:\s*var\(--s-1\)/);
  });

  it("result content indents to the code text edge via the cm gutter token", () => {
    expect(css).toMatch(/--cm-gutter-w:\s*44px/);
    expect(css).toMatch(/--cm-text-inset:\s*calc\(var\(--cm-gutter-w\)/);
    expect(css).toMatch(/\.paragraph-result\s*{[^}]*padding:[^;]*var\(--cm-text-inset\)/);
    expect(css).toMatch(/--gutter-w:\s*calc\(20px \+ var\(--s-2\)\)/);
  });

  it("running indicators animate and stop under reduced motion", () => {
    for (const kf of ["run-slide", "run-edge"]) {
      expect(css).toMatch(new RegExp(`@keyframes ${kf}\\b`));
    }
    expect(css).toMatch(/\.progress-bar\.indeterminate \.fill\s*{[^}]*animation:\s*run-slide/);
    expect(css).toMatch(/\.pblock\.running\s*{[^}]*animation:\s*run-edge/);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*{[^}]*\.progress-bar\.indeterminate \.fill[^}]*animation:\s*none/s);
  });

  it("the run glyph swaps to a single hover icon", () => {
    expect(css).toMatch(/\.pg-glyph \.i-hover\s*{[^}]*display:\s*none/);
    expect(css).toMatch(/\.pg-glyph:hover \.i-hover\s*{[^}]*display:\s*block/);
    expect(css).toMatch(/\.pg-glyph:hover \.i-state\s*{[^}]*display:\s*none/);
  });
});

describe("window frame", () => {
  it("has no background of its own, so the vibrant window shows through it", () => {
    for (const sel of [".titlebar", ".rail", ".status-bar"]) {
      expect(ruleBody(sel)).toMatch(/background\s*:\s*transparent/);
    }
    expect(ruleBody("html.vibrant body, html.vibrant #root, html.vibrant .shell")).toMatch(/background\s*:\s*transparent/);
  });

  it("main and explorer are opaque panes without a box", () => {
    expect(ruleBody(".main")).toMatch(/background\s*:\s*var\(--content\)/);
    expect(ruleBody(".explorer")).toMatch(/background\s*:\s*var\(--sidebar\)/);
    for (const sel of [".main", ".explorer"]) expect(ruleBody(sel)).not.toMatch(/border|margin/);
  });
});

describe("sizes that TypeScript repeats", () => {
  it.each([
    ["--table-row-h", "./components/table/rowScroll.ts", "ROW_HEIGHT"],
    ["--rail-w", "./app/SidebarPanel.tsx", "RAIL_WIDTH"],
  ])("%s is equal to the constant in %s", (token, file, constant) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const px = css.match(new RegExp(`${token}:\\s*(\\d+)px`))![1];
    expect(source).toContain(`const ${constant} = ${px};`);
  });
});

describe("status bar", () => {
  it("has a fixed height and does not shrink", () => {
    expect(css).toMatch(/--status-h:\s*22px/);
    expect(ruleBody(".status-bar")).toMatch(/height\s*:\s*var\(--status-h\)/);
    expect(ruleBody(".status-bar")).toMatch(/flex\s*:\s*none/);
  });

  it("keeps a long message on one line with an ellipsis", () => {
    const text = ruleBody(".sb-text");
    expect(text).toMatch(/overflow\s*:\s*hidden/);
    expect(text).toMatch(/text-overflow\s*:\s*ellipsis/);
    expect(text).toMatch(/white-space\s*:\s*nowrap/);
    expect(ruleBody(".sb-message")).toMatch(/min-width\s*:\s*0/);
  });

  it("stays above the overlay of a dialog", () => {
    const overlay = Number(ruleBody(".modal-overlay.top").match(/z-index\s*:\s*(\d+)/)![1]);
    const bar = Number(ruleBody(":root:has(.modal-overlay) .status-bar").match(/z-index\s*:\s*(\d+)/)![1]);
    expect(bar).toBeGreaterThan(overlay);
  });

  it("the notification panel wraps and lets the user select the full text of a message", () => {
    expect(css).toMatch(/\.sp-text\s*{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.sp-text\s*{\s*user-select:\s*text/);
    expect(ruleBody(".sp-list")).toMatch(/overflow\s*:\s*auto/);
  });

  it("no toast styles are left", () => {
    expect(css).not.toMatch(/\.toast/);
    expect(css).not.toMatch(/\.loading-bar|\.run-bar/);
  });
});

describe("spacing scale", () => {
  it("every padding/margin/gap uses a scale var, token, 0, auto, or a hairline px", () => {
    const offenders: string[] = [];
    const prop = /(?:^|[;\s{])((?:padding|margin|row-gap|column-gap|gap)(?:-[a-z]+)?)\s*:\s*([^;}]+)/g;
    let m: RegExpExecArray | null;
    while ((m = prop.exec(css))) {
      const [decl, name, value] = m;
      const line = css.slice(0, m.index).split("\n").length;
      const vals = value.trim().split(/\s+/);
      for (const v of vals) {
        if (/^-?[12]px$|^0$|^auto$/.test(v)) continue;
        if (/^var\(/.test(v)) continue;
        if (/^-?\d/.test(v) || v.endsWith("%") || v.endsWith("px") || v.endsWith("vh") || v.endsWith("vw")) {
          offenders.push(`line ${line}: ${name}: ${v}   (${decl.trim()})`);
        }
      }
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("notebook panels", () => {
  it("lets only text fields grow, so a checkbox keeps its size", () => {
    expect(css).not.toMatch(/\.note-nav-controls input\s*\{/);
    expect(css).toMatch(/\.note-nav-controls input:not\(\[type="checkbox"\]\)\s*\{[^}]*flex:\s*1/);
  });
});
