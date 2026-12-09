/**
 * Intermediate slide representation shared by the .pptx (OOXML) and the
 * legacy .ppt (OLE / MS-PPT) parsers.
 *
 * Everything is expressed in PostScript points (1pt = 1/72 inch) so the
 * renderer and the PDF writer can work in a single unit system.
 */

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface ImageAsset {
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
}

export interface GradientStop {
  pos: number; // 0..1
  color: RGBA;
}

export type Fill =
  | { kind: "none" }
  | { kind: "solid"; color: RGBA }
  | { kind: "gradient"; stops: GradientStop[]; angleDeg: number; radial: boolean }
  | { kind: "pattern"; prst: string; fg: RGBA; bg: RGBA }
  | { kind: "image"; image: ImageAsset };

export interface LineStyle {
  visible: boolean;
  widthPt: number;
  fill: Fill;
  dash?: string;
  head?: string;
  tail?: string;
}

export interface Shadow {
  color: RGBA;
  blurPt: number;
  distPt: number;
  dirDeg: number;
}

/* ------------------------------------------------------------------ text */

export interface TextRun {
  text: string;
  sizePt: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: RGBA;
  font: string;
  /** extra letter spacing, in points */
  spacingPt: number;
  /** baseline offset as a percentage of font size */
  baseline: number;
  highlight?: RGBA;
}

export type AlignH = "l" | "ctr" | "r" | "just" | "dist";
export type AlignV = "t" | "ctr" | "b";

export type BulletSpec =
  | { kind: "none" }
  | { kind: "char"; char: string; font?: string; color?: RGBA; sizePct?: number }
  | { kind: "auto"; fmt: string; color?: RGBA };

export interface TextParagraph {
  /** runs of a single paragraph, hard line breaks split into new paragraphs */
  runs: TextRun[];
  align: AlignH;
  level: number;
  /** left margin / hanging indent, in points */
  marL: number;
  indent: number;
  spaceBefore: number;
  spaceAfter: number;
  /** multiple of font line height, undefined = auto */
  lineSpacing?: number;
  bullet?: BulletSpec;
  bulletFont?: string;
  defColor?: RGBA;
  defSize?: number;
}

export interface TextBody {
  paras: TextParagraph[];
  anchor: AlignV;
  /** insets in points */
  ins: { l: number; r: number; t: number; b: number };
  wrap: boolean;
  normAutofit: boolean;
  fontScale: number;
  lnSpcReduction: number;
  vert?: string;
}

/* ---------------------------------------------------------------- shapes */

export interface XForm {
  x: number;
  y: number;
  w: number;
  h: number;
  /** clockwise rotation in degrees */
  rot: number;
  flipH: boolean;
  flipV: boolean;
  /** group child-space origin (groups remap their children through these) */
  chOff?: { x: number; y: number };
  /** group child-space extent */
  chExt?: { w: number; h: number };
}

export type Geom =
  | { type: "rect" }
  | { type: "roundRect"; radius: number }
  | { type: "ellipse" }
  | { type: "line" }
  | { type: "triangle" }
  | { type: "diamond" }
  | { type: "parallelogram" }
  | { type: "poly"; pts: Array<[number, number]>; closed: boolean };

interface ShapeBase {
  xf: XForm;
  name?: string;
  shadow?: Shadow;
  text?: TextBody;
}

export interface PathShape extends ShapeBase {
  kind: "path";
  geom: Geom;
  fill: Fill;
  line: LineStyle;
  /** original preset geometry name, kept for debugging */
  prst?: string;
}

export interface ImageShape extends ShapeBase {
  kind: "image";
  image: ImageAsset;
  /** crop fractions of the source image */
  crop: { l: number; t: number; r: number; b: number };
  fill: Fill;
  line: LineStyle;
}

export interface TableCell {
  body?: TextBody;
  fill: Fill;
  line?: LineStyle;
  spanH: number;
  spanV: number;
  isHeader: boolean;
}

export interface TableShape extends ShapeBase {
  kind: "table";
  colW: number[];
  rowH: number[];
  cells: TableCell[][];
  /** first row / first column emphasis flags from the table style */
  firstRow: boolean;
  bandRow: boolean;
}

export interface GroupShape extends ShapeBase {
  kind: "group";
  children: Shape[];
}

export type Shape = PathShape | ImageShape | TableShape | GroupShape;

/* ----------------------------------------------------------------- deck */

export interface PptSlide {
  index: number;
  shapes: Shape[];
  bg: Fill;
  title: string;
}

export interface PptDeck {
  /** slide size in points */
  wPt: number;
  hPt: number;
  slides: PptSlide[];
  source: "pptx" | "ppt";
  /** true when the deck was reconstructed from a legacy binary file */
  reconstructed: boolean;
  skipped: number;
  warnings: string[];
}

export const EMU_PER_PT = 12700;
export const EMU_PER_IN = 914400;
export const SHAP_PER_IN = 576;

export const emuToPt = (v: number) => v / EMU_PER_PT;
export const shapToPt = (v: number) => (v * 72) / SHAP_PER_IN;

export const NO_FILL: Fill = { kind: "none" };

export const defaultLine = (visible = false, widthPt = 0.75): LineStyle => ({
  visible,
  widthPt,
  fill: NO_FILL,
});

export const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };
export const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };
