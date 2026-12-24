import type { ConnectionType } from "../connections/types";
import sparkSvg from "../assets/brands/apachespark.svg?raw";
import hadoopSvg from "../assets/brands/apachehadoop.svg?raw";
import hiveSvg from "../assets/brands/apachehive.svg?raw";
import kafkaSvg from "../assets/brands/apachekafka.svg?raw";
import flinkSvg from "../assets/brands/apacheflink.svg?raw";
import glueSvg from "../assets/brands/aws-glue.svg?raw";
import emrSvg from "../assets/brands/aws-emr.svg?raw";
import s3Svg from "../assets/brands/s3.svg?raw";
import zeppelinPng from "../assets/brands/zeppelin.png";

import { themeName, type ThemeName } from "../appearance";

const FALLBACK_LIGHT = "#E4E8E8";
// The sidebar color of each theme, and the gray that replaces a brand color with too little contrast on it.
const ICON_SURFACE: Record<ThemeName, { bg: string; fallback: string }> = {
  dark: { bg: "#181C1D", fallback: FALLBACK_LIGHT },
  light: { bg: "#F1F4F4", fallback: "#566465" },
};
const MIN_CONTRAST = 3;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function iconColor(hex: string, theme: ThemeName = "dark"): string {
  const surface = ICON_SURFACE[theme];
  const l = luminance(hex);
  const b = luminance(surface.bg);
  const ratio = (Math.max(l, b) + 0.05) / (Math.min(l, b) + 0.05);
  return ratio >= MIN_CONTRAST ? hex : surface.fallback;
}

interface Brand {
  hex: string;
  svg?: string;
  img?: string;
}

const BRANDS: Partial<Record<ConnectionType, Brand>> = {
  "spark-history": { hex: "#E25A1C", svg: sparkSvg },
  "spark-master": { hex: "#E25A1C", svg: sparkSvg },
  yarn: { hex: "#66CCFF", svg: hadoopSvg },
  hdfs: { hex: "#66CCFF", svg: hadoopSvg },
  hive: { hex: "#FDEE21", svg: hiveSvg },
  flink: { hex: "#E6526F", svg: flinkSvg },
  glue: { hex: "#8C4FFF", svg: glueSvg },
  emr: { hex: "#8C4FFF", svg: emrSvg },
  kafka: { hex: "#231F20", svg: kafkaSvg },
  s3: { hex: "#7AA116", svg: s3Svg },
  zeppelin: { hex: "#3071A9", img: zeppelinPng },
};

export function hasBrand(type?: ConnectionType): boolean {
  return type !== undefined && type in BRANDS;
}

export default function BrandIcon(props: { type: ConnectionType; size?: number }) {
  const def = () => BRANDS[props.type];
  const size = () => props.size ?? 14;
  return (
    <>
      {def()?.img ? (
        <img
          class="brand-icon"
          src={def()!.img}
          alt=""
          style={{ height: `${size()}px`, width: `${size()}px`, "object-fit": "contain" }}
        />
      ) : (
        <span
          class="brand-icon"
          aria-hidden="true"
          style={{ "--brand-color": iconColor(def()?.hex ?? FALLBACK_LIGHT, themeName()), width: `${size()}px`, height: `${size()}px` }}
          // eslint-disable-next-line solid/no-innerhtml -- the app bundles the SVG
          innerHTML={def()?.svg ?? ""}
        />
      )}
    </>
  );
}
