import type { ZeppelinOutputConfig, ZeppelinParagraphConfig } from "./types";

export function isCollapsed(config: { editorHide?: boolean; tableHide?: boolean } | undefined): boolean {
  return config?.editorHide === true && config?.tableHide === true;
}

export const FULL_WIDTH_COLUMNS = 12;

/** The width of a paragraph in Zeppelin columns, from 1 to 12. */
export function columnWidth(config: ZeppelinParagraphConfig | null | undefined): number {
  const columns = Math.round(Number(config?.colWidth));
  return columns >= 1 && columns <= FULL_WIDTH_COLUMNS ? columns : FULL_WIDTH_COLUMNS;
}

// Zeppelin writes this height for each output, so it does not show a choice of the user.
export const DEFAULT_OUTPUT_HEIGHT = 300;

// The Zeppelin page also writes graph.height for text and HTML, but it uses it only for tables.
const usesGraphHeight = (type: string | null | undefined) => type === "TABLE";

/** The height in pixels that the user set for an output. Undefined means an automatic height. */
export function outputHeight(
  config: ZeppelinParagraphConfig | null | undefined, index: number, type: string | null | undefined,
): number | undefined {
  const outputs = config?.results as Record<number, ZeppelinOutputConfig | null> | null | undefined;
  const output = outputs?.[index];
  const height = Number(usesGraphHeight(type) ? output?.graph?.height : output?.textHeight);
  return Number.isFinite(height) && height > 0 && height !== DEFAULT_OUTPUT_HEIGHT ? height : undefined;
}

export function withOutputHeight(
  config: ZeppelinParagraphConfig, index: number, height: number, type: string | null | undefined,
): ZeppelinParagraphConfig {
  return withOutputConfig(config, index, output => usesGraphHeight(type)
    ? { ...output, graph: { ...output?.graph, height } }
    : { ...output, textHeight: height });
}

export function withOutputConfig(
  config: ZeppelinParagraphConfig, index: number, change: (output: ZeppelinOutputConfig | undefined) => ZeppelinOutputConfig,
): ZeppelinParagraphConfig {
  const { results } = config;
  if (!Array.isArray(results)) return { ...config, results: { ...results, [index]: change(results?.[index]) } };
  const outputs = [...results];
  while (outputs.length <= index) outputs.push({});
  outputs[index] = change(outputs[index]);
  return { ...config, results: outputs };
}
