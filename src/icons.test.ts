import { describe, expect, it } from "vitest";
import { iconColor, hasBrand } from "./components/BrandIcon";

describe("iconColor", () => {
  it("keeps brand colors with >= 3:1 contrast on the dark background", () => {
    expect(iconColor("#E25A1C")).toBe("#E25A1C");
    expect(iconColor("#66CCFF")).toBe("#66CCFF");
    expect(iconColor("#7AA116")).toBe("#7AA116");
    expect(iconColor("#3071A9")).toBe("#3071A9");
  });

  it("falls back to light gray when the brand color is too dark", () => {
    expect(iconColor("#231F20")).toBe("#E8E8EA");
    expect(iconColor("#101010")).toBe("#E8E8EA");
  });
});

describe("iconColor on the light theme", () => {
  it("keeps a brand color that is clear on a light background, and uses dark gray for one that is too light", () => {
    expect(iconColor("#E25A1C", "light")).toBe("#E25A1C");
    expect(iconColor("#231F20", "light")).toBe("#231F20");
    expect(iconColor("#66CCFF", "light")).toBe("#4A4A52");
  });
});

describe("hasBrand", () => {
  it("covers the product types", () => {
    for (const t of ["spark-history", "yarn", "hdfs", "hive", "kafka", "s3", "zeppelin"] as const) {
      expect(hasBrand(t)).toBe(true);
    }
    expect(hasBrand(undefined)).toBe(false);
  });
});
