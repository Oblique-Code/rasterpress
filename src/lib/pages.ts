/**
 * Paper sizes shared by the raster tools. Everything is in PostScript points
 * (72pt = 1in) so a page created here prints at the size it claims.
 */

export interface PagePreset {
  w: number;
  h: number;
  label: string;
  hint: string;
}

/** `match` is resolved by the caller from the artwork's own dimensions */
export const PAGE_PRESETS: Record<
  "match" | "a4" | "a4-landscape" | "letter" | "letter-landscape" | "legal" | "legal-landscape",
  PagePreset
> = {
  match: { w: 0, h: 0, label: "MATCH", hint: "One page per image, sized to the image" },
  a4: { w: 595.28, h: 841.89, label: "A4", hint: "210 × 297 mm portrait" },
  "a4-landscape": { w: 841.89, h: 595.28, label: "A4 ↔", hint: "297 × 210 mm landscape" },
  letter: { w: 612, h: 792, label: "US LETTER", hint: "8.5 × 11 in portrait" },
  "letter-landscape": { w: 792, h: 612, label: "LETTER ↔", hint: "11 × 8.5 in landscape" },
  legal: { w: 612, h: 1008, label: "US LEGAL", hint: "8.5 × 14 in portrait" },
  "legal-landscape": { w: 1008, h: 612, label: "LEGAL ↔", hint: "14 × 8.5 in landscape" },
};

export type PageKey = keyof typeof PAGE_PRESETS;

/** images are assumed to be 96 dpi when a page is sized to "match" the artwork */
export const SCREEN_DPI = 96;
export const pxToPt = (px: number) => (px * 72) / SCREEN_DPI;

/** swap a preset to the orientation the artwork wants */
export function orientTo(preset: PagePreset, wide: boolean): { w: number; h: number } {
  const landscape = preset.w > preset.h;
  if (wide && !landscape) return { w: preset.h, h: preset.w };
  if (!wide && landscape) return { w: preset.h, h: preset.w };
  return { w: preset.w, h: preset.h };
}
